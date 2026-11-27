// Rescue executor, the Watcher's onAlarm hook: sizes the rescue, sends it with a fresh Pyth price (one in flight),
// waits for the HyperCore credit, tops up isolated margin and, opt-in, shrinks. Every side effect goes through deps.
import type { PublicKey } from "@solana/web3.js";
import { fastFeeFor, type FeeQuote, type ForwardStatus } from "../../sdk/src/cctp.js";
import { SIDE_LONG, type ReserveAccount, type ReserveParams } from "../../sdk/src/program.js";
import type { AccountBook } from "./book.js";
import type { WatchConfig } from "./config.js";
import type { Emit } from "./events.js";
import { CREDIT_TYPES, type Agent, type HlReader } from "./hl.js";
import type { PriceSource, PriceUpdate } from "./pyth.js";
import type { AlarmContext } from "./watch.js";

export const MIN_RESCUE = 1_000_000n; // 1 USDC in base units: anything smaller is not worth a transfer
export const MAX_ATTEMPTS = 3;
export const RETRY_MS = 1000;
export const CREDIT_POLL_MS = 500;
export const CREDIT_TIMEOUT_MS = 120_000;
export const CREDIT_LOOKBACK_MS = 5_000; // the venue's clock may trail ours
export const SHRINK_FRACTION = 0.25;
export const SHRINK_GAP_MS = 60_000;
/** Hyperliquid testnet credits at most $1,000 of CCTP deposits per address, ever; past it a credit is dropped for good
 *  (Circle and Hyperliquid support, Nov 2026). The keeper stops short, counting the lifetime total of every reserve on
 *  the address that it has read (AccountBook). */
export const TESTNET_LIFETIME_LIMIT = 950_000_000n;
/** After an alarm the backup is read again at most this often (Rescuer.backup). */
export const BACKUP_AFTER_ALARM_MS = 5_000;
const RESCUE_WINDOW_SECS = 3600n; // programs/talos/src/constants.rs RESCUE_WINDOW_SECS
const MAX_FEE_BPS_OF_AMOUNT = 500n; // programs/talos/src/constants.rs MAX_FEE_BPS_OF_AMOUNT
const ERROR_MAX = 300;

/** Mirror of `pyth::alarm_crossed` (programs/talos/src/pyth.rs), so an uncrossed alarm costs no transaction. */
export function alarmCrossed(side: number, priceE8: bigint, alarmE8: bigint, tolBps: number) {
  const tol = BigInt(tolBps);
  return side === SIDE_LONG
    ? priceE8 * 10_000n <= alarmE8 * (10_000n + tol)
    : priceE8 * 10_000n >= alarmE8 * (10_000n - tol);
}

export interface RescueChain {
  readReserve(): Promise<ReserveAccount>;
  vaultBalance(mint: PublicKey): Promise<bigint>;
  /** Posts `update` and runs `rescue`; resolves once confirmed. */
  sendRescue(a: {
    amount: bigint;
    maxFee: bigint;
    update: PriceUpdate;
    feedIdHex: string;
    mint: PublicKey;
  }): Promise<{ sig: string; pythTxs: string[] }>;
}

export interface RescuerDeps {
  chain: RescueChain;
  price: PriceSource;
  quoteFee: (amount: bigint) => Promise<FeeQuote>;
  hl: Pick<HlReader, "position" | "ledger">;
  agent?: Pick<Agent, "addIsolatedMargin" | "shrink">;
  emit: Emit;
  /** One per keeper process, shared by every Rescuer: credit claims and lifetime totals per HyperCore address. */
  book: AccountBook;
  appendLog: (line: RescueLogLine) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  dryRun: boolean;
  sandbox?: boolean; // the position is simulated: no margin to add, and the shrink is simCut
  /** Sandbox only: cuts the simulated position (Sandbox.cut) in place of the agent's reduce-only order. */
  simCut?: (fraction: number, mark: number) => { sizeBefore: number; sizeAfter: number; liqPx: number } | null;
  testnetHl?: boolean; // a missing credit then gets TESTNET_CREDIT_HINT
  /** Sandbox only: Hyperliquid testnet does not credit CCTP deposits (hyperliquid-dex/node#177), so once Iris says
   *  Circle's forward is COMPLETE the credit is simulated on the position (Sandbox.topUp) instead of awaited. */
  simCredit?: {
    forward: (sig: string) => Promise<ForwardStatus | null>;
    topUp: (usdc: number) => { liqPx: number };
  };
}

export const SANDBOX_NOTE = "simulated position; the credit is real on Hyperliquid testnet";
/** Iris poll for the sandbox's forward: a fast forward takes several seconds, so once a second is plenty. */
export const SIM_FORWARD_POLL_MS = 1_000;
export const SIM_CREDIT_NOTE =
  "simulated credit: Circle's forward to HyperCore is real and COMPLETE; Hyperliquid testnet drops CCTP credits (hyperliquid-dex/node#177)";
export const SIM_CUT_NOTE = "simulated cut: no venue order; liqPx ignores maintenance margin and fees";
/** Circle's testnet forwarder silently drops credits to addresses with no mainnet state (docs/sandbox.md). */
export const TESTNET_CREDIT_HINT = "on testnet the address may lack Hyperliquid mainnet state, see docs/sandbox.md";

export type Step = "alarm" | "rescue_sent" | "solana_confirmed" | "hl_credited" | "margin_added";

/** One line of docs/rescue-log.jsonl (docs/rescue-log.md). Steps not reached are absent. */
export interface RescueLogLine {
  reserve: string;
  coin: string;
  amount: string;
  maxFee?: string;
  fast?: boolean;
  quote?: { bps: number; forwardFeeHigh: string };
  pythPriceE8?: string;
  sig?: string;
  pythTxs?: string[];
  attempts?: number; // sends made; when more than one, the fee and price are the last attempt's
  credited?: number;
  margin?: "isolated" | "cross" | "none";
  sandbox?: true; // a devnet judge-sandbox rescue, not a mainnet sample
  simulated?: true; // F-29: the credit is simulated once Circle's forward completed; t.hl_credited is not measured
  t: Partial<Record<Step, number>>;
  secondsSinceAlarm: Partial<Record<Step, number>>;
  error?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX);
const min = (...xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a));
const max = (a: bigint, b: bigint) => (b > a ? b : a);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
export const feedHex = (p: ReserveParams) => "0x" + Buffer.from(p.pythFeedId).toString("hex");

/** What the rescue window still allows this hour: max_per_hour less what the current window spent. */
const hourlyLeftOf = (r: ReserveAccount, nowS: bigint) =>
  r.params.maxPerHour - (nowS - r.windowStart < RESCUE_WINDOW_SECS ? r.windowSpent : 0n);

export class Rescuer {
  private inFlight = false;
  private lastShrink = -Infinity;
  private lastBackup = "";
  private backupRun: Promise<void> = Promise.resolve();
  private backupAt = -Infinity;
  private backupFailing = false;

  constructor(
    private readonly c: WatchConfig,
    private readonly d: RescuerDeps,
  ) {}

  /** Never runs twice at once: a second alarm while one rescue is pending returns at once. */
  onAlarm = async (ctx: AlarmContext) => {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      await this.run(ctx);
    } finally {
      this.inFlight = false;
      // The backup may have moved: read it again, at most every BACKUP_AFTER_ALARM_MS (the watcher calls onAlarm on
      // every crossed tick), and without holding the watcher.
      if (this.d.now() - this.backupAt >= BACKUP_AFTER_ALARM_MS) void this.backup(ctx.reserve);
    }
  };

  /** The backup as the program holds it, for the terminal: emitted only when it changed, so the log keeps one line per
   *  change. Reads run one at a time, so a slow read never lands after a newer one. `hourlyLeft` is the program's
   *  window; a rescue also keeps room for the fee, so a small remainder can still be refused. Never rejects; a failed
   *  read is said once, and the next call reads again. */
  backup = (reserve: string) => (this.backupRun = this.backupRun.then(() => this.readBackup(reserve)));

  private async readBackup(reserve: string) {
    const { chain, emit, now } = this.d;
    this.backupAt = now();
    try {
      const r = await chain.readReserve();
      const vault = await chain.vaultBalance(r.mint);
      const e = {
        type: "backup" as const,
        vault,
        maxPerRescue: r.params.maxPerRescue,
        maxPerHour: r.params.maxPerHour,
        hourlyLeft: max(0n, hourlyLeftOf(r, BigInt(Math.floor(now() / 1000)))),
        shrinkOptIn: r.params.shrinkOptIn,
        paused: r.paused,
        ...(this.d.testnetHl && { testnetLifetimeLeft: this.testnetLeft(reserve, r) }),
      };
      const key = JSON.stringify(e, (_, v) => (typeof v === "bigint" ? v.toString() : v));
      this.backupFailing = false;
      if (key === this.lastBackup) return;
      this.lastBackup = key;
      emit({ ...e, reserve });
    } catch (err) {
      if (!this.backupFailing) emit({ type: "error", reserve, error: `backup read failed: ${message(err)}` });
      this.backupFailing = true;
    }
  }

  /** The address's testnet allowance left, from this fresh read and the other reserves' last ones. */
  private testnetLeft(reserve: string, r: ReserveAccount) {
    return max(0n, TESTNET_LIFETIME_LIMIT - this.d.book.noteRescued(this.c.hlUser, reserve, r.totalRescued));
  }

  private async run(ctx: AlarmContext) {
    const { chain, emit, now } = this.d;
    const { reserve, t: t0 } = ctx;
    const r = await chain.readReserve();
    if (r.paused) return emit({ type: "error", reserve, error: "reserve is paused" });
    const want = r.params.side === SIDE_LONG ? "long" : "short";
    if (want !== ctx.pos.side)
      return emit({ type: "error", reserve, error: `reserve protects a ${want}, position is ${ctx.pos.side}` });
    const nowS = BigInt(Math.floor(now() / 1000));
    if (r.lastRescueTs > 0n && nowS - r.lastRescueTs < BigInt(r.params.cooldownSecs)) return; // one still landing

    const vault = await chain.vaultBalance(r.mint);
    const hourlyLeft = hourlyLeftOf(r, nowS);
    // The window counts amount + maxFee, so leave room for the largest fee the program would accept.
    const feeRoom = min(
      r.params.maxFeeCap,
      ceilDiv(hourlyLeft * MAX_FEE_BPS_OF_AMOUNT, 10_000n + MAX_FEE_BPS_OF_AMOUNT),
    );
    const testnetLeft = this.d.testnetHl ? this.testnetLeft(reserve, r) : vault;
    const amount = min(vault, r.params.maxPerRescue, hourlyLeft - feeRoom, testnetLeft);
    if (vault < MIN_RESCUE) {
      emit({ type: "reserve_empty", reserve, vault });
      return this.maybeShrink(ctx, r);
    }
    if (amount < MIN_RESCUE) {
      emit({
        type: "refused_cap",
        reserve,
        hourlyLeft,
        maxPerRescue: r.params.maxPerRescue,
        ...(testnetLeft < MIN_RESCUE && { testnetLifetimeLeft: testnetLeft }),
      });
      return this.maybeShrink(ctx, r);
    }

    const line: RescueLogLine = {
      reserve,
      coin: ctx.pos.coin,
      amount: amount.toString(),
      ...(this.d.sandbox && { sandbox: true as const }),
      t: { alarm: t0 },
      secondsSinceAlarm: { alarm: 0 },
    };
    const stamp = (type: Step, t: number, extra: Record<string, unknown> = {}) => {
      const secondsSinceAlarm = (t - t0) / 1000;
      line.t[type] = t;
      line.secondsSinceAlarm[type] = secondsSinceAlarm;
      emit({ type, reserve, t, secondsSinceAlarm, ...extra });
    };
    try {
      await this.rescue(ctx, r, amount, line, stamp);
    } catch (e) {
      line.error = message(e);
      emit({ type: "error", reserve, error: line.error });
    } finally {
      if (line.t.rescue_sent !== undefined) this.d.appendLog(line);
    }
  }

  private async rescue(
    ctx: AlarmContext,
    r: ReserveAccount,
    amount: bigint,
    line: RescueLogLine,
    stamp: (type: Step, t: number, extra?: Record<string, unknown>) => void,
  ) {
    const { chain, price, quoteFee, emit, now, sleep } = this.d;
    const { reserve, pos } = ctx;
    const feedIdHex = feedHex(r.params);
    // Any attempt we sent may be the one that lands, so the credit watch starts at the first send and allows the
    // largest fee of them all.
    let firstT1 = 0;
    let worstFee = 0n;
    let landed = false;
    let lastError = "";
    const landedLate = async () => {
      if (!firstT1) return false;
      const again = await chain.readReserve().catch(() => null);
      if (!again || again.lastRescueTs === r.lastRescueTs) return false;
      stamp("solana_confirmed", now(), { landed: "reread" });
      return true;
    };
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !landed; attempt++) {
      if (attempt > 1) await sleep(RETRY_MS);
      try {
        const update = await price.latest(feedIdHex);
        // A MockPrice only moves on a button press; once older than the program allows, every send would fail.
        if (attempt === 1 && this.d.sandbox && now() / 1000 - update.publishTime > r.params.maxPriceAgeSecs) {
          const note = "MockPrice is older than maxPriceAgeSecs: press crash again";
          return emit({ type: "rescue_skipped", reserve, priceE8: update.priceE8, stale: true, note });
        }
        if (!alarmCrossed(r.params.side, update.priceE8, r.params.alarmPriceE8, r.params.priceToleranceBps)) {
          if (await landedLate()) {
            landed = true;
            break;
          }
          emit({ type: "rescue_skipped", reserve, priceE8: update.priceE8, alarmPriceE8: r.params.alarmPriceE8 });
          if (firstT1) line.error = "alarm no longer crossed after a failed send";
          return;
        }
        const quote = await quoteFee(amount);
        const shareCap = (amount * MAX_FEE_BPS_OF_AMOUNT) / 10_000n; // the program refuses more
        if (shareCap < quote.forwardFeeHigh) {
          // Policy: when 5% can't even cover the forward fee the rescue is too small to be worth sending (it could
          // only run as a slow standard transfer), so treat it like an amount under the minimum and try the shrink.
          if (await landedLate()) {
            landed = true;
            break;
          }
          const { forwardFeeHigh } = quote;
          emit({ type: "rescue_skipped", reserve, reason: "fee_share", amount, shareCap, forwardFeeHigh });
          if (firstT1) line.error = "fee_share after a failed send";
          return this.maybeShrink(ctx, r);
        }
        const maxFee = min(quote.maxFee, r.params.maxFeeCap, shareCap);
        // Under the unpadded fast fee, Circle silently runs a ~28 s standard transfer.
        const fast = maxFee >= fastFeeFor(amount, quote.bps, quote.forwardFeeHigh);
        Object.assign(line, {
          maxFee: maxFee.toString(),
          fast,
          quote: { bps: quote.bps, forwardFeeHigh: quote.forwardFeeHigh.toString() },
          pythPriceE8: update.priceE8.toString(),
        });
        if (this.d.dryRun) {
          emit({ type: "rescue_planned", reserve, amount, maxFee, fast, priceE8: update.priceE8 });
          return;
        }
        const t1 = now();
        const sent = {
          amount,
          maxFee,
          fast,
          priceE8: update.priceE8,
          attempt,
          ...(this.d.sandbox && { sandbox: true }),
        };
        if (firstT1) emit({ type: "rescue_sent", reserve, t: t1, secondsSinceAlarm: (t1 - ctx.t) / 1000, ...sent });
        else stamp("rescue_sent", (firstT1 = t1), sent); // the log keeps the first send as t1
        worstFee = max(worstFee, maxFee);
        line.attempts = attempt;
        const { sig, pythTxs } = await chain.sendRescue({ amount, maxFee, update, feedIdHex, mint: r.mint });
        Object.assign(line, { sig, pythTxs });
        stamp("solana_confirmed", now(), { sig, pythTxs: pythTxs.length });
        landed = true;
      } catch (e) {
        lastError = message(e);
        // A send can fail on our side after it landed: the reserve says which, and a landed rescue is never resent.
        if (await landedLate()) landed = true;
        else emit({ type: "error", reserve, error: lastError, attempt });
      }
    }
    if (!landed) {
      line.error = lastError;
      return emit({ type: "rescue_failed", reserve, error: lastError, attempts: MAX_ATTEMPTS });
    }

    if (this.d.simCredit) return this.simulateCredit(line, amount, stamp);

    const credit = await this.waitForCredit(firstT1 - CREDIT_LOOKBACK_MS, amount - worstFee, amount);
    if (!credit) {
      line.error = `no HyperCore credit within ${CREDIT_TIMEOUT_MS / 1000} s`;
      if (this.d.testnetHl) line.error += `; ${TESTNET_CREDIT_HINT}`;
      return emit({ type: "error", reserve, error: line.error, sig: line.sig });
    }
    line.credited = credit.usdc;
    stamp("hl_credited", credit.time, { usdc: credit.usdc, ledgerType: credit.type });

    if (this.d.sandbox) {
      line.margin = "none";
      stamp("margin_added", credit.time, { sandbox: true, usdc: credit.usdc, note: SANDBOX_NOTE });
    } else if (!pos.isolated) {
      line.margin = "cross"; // cross margin uses the free balance as it is
      stamp("margin_added", credit.time, { margin: "cross", usdc: credit.usdc });
    } else if (this.d.agent) {
      await this.d.agent.addIsolatedMargin(pos.coin, pos.side, credit.usdc);
      line.margin = "isolated";
      stamp("margin_added", now(), { margin: "isolated", usdc: credit.usdc });
    } else {
      line.margin = "none";
      line.error = "isolated position but no agent key: the credit sits in the free balance";
      emit({ type: "error", reserve, error: line.error });
    }
  }

  /** Sandbox: waits for Circle's forward (real), then credits the simulated position with what Circle delivered. */
  private async simulateCredit(
    line: RescueLogLine,
    amount: bigint,
    stamp: (type: Step, t: number, extra?: Record<string, unknown>) => void,
  ) {
    const { simCredit, now, sleep, emit } = this.d;
    if (!line.sig) {
      // The send threw after it landed (found by rereading the reserve): no signature for Iris to look up.
      line.error = "no rescue signature to follow on Iris";
      return emit({ type: "error", reserve: line.reserve, error: line.error });
    }
    const deadline = now() + CREDIT_TIMEOUT_MS;
    for (;;) {
      const f = await simCredit!.forward(line.sig).catch(() => null);
      if (f?.state === "COMPLETE" && f.txHash) {
        const usdc = Number(amount - (f.feeExecuted ?? 0n)) / 1e6;
        const { liqPx } = simCredit!.topUp(usdc);
        line.credited = usdc;
        line.margin = "none";
        line.simulated = true;
        const extra = { usdc, simulated: true, forwardTxHash: f.txHash, liqPx, note: SIM_CREDIT_NOTE };
        stamp("hl_credited", now(), extra);
        stamp("margin_added", now(), { ...extra, sandbox: true });
        return;
      }
      if (f?.state === "FAILED" || now() >= deadline) {
        line.error =
          f?.state === "FAILED"
            ? "Circle's forward to HyperCore FAILED"
            : `no HyperCore credit within ${CREDIT_TIMEOUT_MS / 1000} s: Circle's forward did not complete`; // read as pending by the app
        return emit({ type: "error", reserve: line.reserve, error: line.error, sig: line.sig });
      }
      await sleep(SIM_FORWARD_POLL_MS);
    }
  }

  /** The first unclaimed credit row worth between `net` and `gross` (a credit is the amount less Circle's fee, never
   *  more), claimed in the shared book so a sibling reserve's rescue on the same address can't take it too. */
  private async waitForCredit(sinceMs: number, net: bigint, gross: bigint) {
    const { hl, book, now, sleep } = this.d;
    const need = Number(net) / 1e6;
    const most = Number(gross) / 1e6;
    const deadline = now() + CREDIT_TIMEOUT_MS;
    for (;;) {
      const rows = await hl.ledger(this.c.hlUser, sinceMs).catch(() => []); // a failed poll is just retried
      const row = rows.find(
        (u) =>
          u.time >= sinceMs &&
          CREDIT_TYPES.includes(u.type) &&
          u.usdc >= need &&
          u.usdc <= most &&
          book.claim(this.c.hlUser, u), // last, so only the row taken is claimed
      );
      if (row) return row;
      if (now() >= deadline) return null;
      await sleep(CREDIT_POLL_MS);
    }
  }

  /** Opt-in fallback once the reserve is spent: shrink 25% instead of being liquidated, at most once a minute. */
  private async maybeShrink(ctx: AlarmContext, r: ReserveAccount) {
    const { agent, hl, now, dryRun, sandbox, simCut } = this.d;
    if (dryRun || !r.params.shrinkOptIn || now() - this.lastShrink < SHRINK_GAP_MS) return;
    const { pos, mark, reserve } = ctx;
    if (sandbox) {
      if (!simCut) return; // a sandbox never falls through to a real order
      const cut = simCut(SHRINK_FRACTION, mark); // same shape as the real event, plus the simulated sizes
      if (!cut) return; // the mark is past the simulated liqPx: nothing left to cut
      this.lastShrink = now();
      const shrunk = { fraction: SHRINK_FRACTION, readdedUsdc: 0, sandbox: true, ...cut, note: SIM_CUT_NOTE };
      return this.d.emit({ type: "shrunk", reserve, ...shrunk });
    }
    if (!agent) return;
    this.lastShrink = now();
    const before = (await hl.position(this.c.hlUser, pos.coin)).withdrawable;
    await agent.shrink(pos.coin, pos.side, pos.size, SHRINK_FRACTION, mark);
    let readdedUsdc = 0;
    if (pos.isolated) {
      // Closing part of an isolated position frees its margin into the free balance: put it back.
      readdedUsdc = Math.max(0, (await hl.position(this.c.hlUser, pos.coin)).withdrawable - before);
      if (readdedUsdc > 0) await agent.addIsolatedMargin(pos.coin, pos.side, readdedUsdc);
    }
    this.d.emit({ type: "shrunk", reserve, fraction: SHRINK_FRACTION, readdedUsdc });
  }
}
