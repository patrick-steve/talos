// Rescue executor over fakes for Solana, Hermes, Iris and the venue, on a clock that `sleep` advances: event order
// and t0..t4, amount and fee, one in flight, price guard, credit watch, top-up, shrink, dry run; agent-check guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import type { Side } from "../../sdk/src/alarm.js";
import { maxFeeFor } from "../../sdk/src/cctp.js";
import {
  SIDE_LONG,
  SIDE_SHORT,
  USDC_MINT_MAINNET,
  type ReserveAccount,
  type ReserveParams,
} from "../../sdk/src/program.js";
import { AccountBook } from "../../keeper/src/book.js";
import type { WatchConfig } from "../../keeper/src/config.js";
import type { EmitInput } from "../../keeper/src/events.js";
import { roundPx, toLedgerRows, type LedgerRow } from "../../keeper/src/hl.js";
import { toE8 } from "../../keeper/src/pyth.js";
import { Rescuer, alarmCrossed, type RescueLogLine } from "../../keeper/src/rescue.js";

const HL_USER = "0x5632c831ae74093163f171e122199a244749e78e";
const CFG: WatchConfig = { owner: "11111111111111111111111111111112", hlUser: HL_USER, coin: "SOL" };
const USDC = 1_000_000n;
const E8 = 100_000_000n;
const T0 = 1_700_000_000_000;
const NOW_S = BigInt(T0 / 1000);
const QUOTE = { bps: 1, forwardFeeHigh: 200_000n };
const STEPS: string[] = ["alarm", "rescue_sent", "solana_confirmed", "hl_credited", "margin_added"];

/** Long, alarm 100, 50 bps tolerance, 50 USDC per rescue, 100 per hour, 30 s cooldown, 1 USDC fee cap. */
function reserveAccount(params: Partial<ReserveParams> = {}, over: Partial<ReserveAccount> = {}): ReserveAccount {
  return {
    owner: PublicKey.default,
    hlRecipient: HL_USER,
    mint: USDC_MINT_MAINNET,
    bump: 255,
    params: {
      keeper: PublicKey.default,
      pythFeedId: new Uint8Array(32).fill(7),
      side: SIDE_LONG,
      alarmPriceE8: 100n * E8,
      priceToleranceBps: 50,
      maxPriceAgeSecs: 30,
      maxPerRescue: 50n * USDC,
      maxPerHour: 100n * USDC,
      cooldownSecs: 30,
      maxFeeCap: USDC,
      keeperAlarmMoveBps: 100,
      shrinkOptIn: false,
      ...params,
    },
    paused: false,
    windowStart: 0n,
    windowSpent: 0n,
    lastRescueTs: 0n,
    lastAlarmUpdateTs: 0n,
    rescueCount: 0,
    totalRescued: 0n,
    alarmAnchorE8: 0n,
    alarmWindowStart: 0n,
    ...over,
  };
}

// land: the rescue lands on chain, then our side throws; late: our side throws and it lands 500 ms later
type SendMode = "ok" | "throw" | "land" | "late";
type Quote = typeof QUOTE;

/** By default the credit row appears 3 s after the send, on the venue's clock. */
const creditAfter3s = (_since: number, now: number, sentAt: number): LedgerRow[] =>
  sentAt && now >= sentAt + 3000 ? [{ time: sentAt + 3000, type: "send", usdc: 49.9 }] : [];

function rig(
  o: {
    reserve?: ReserveAccount;
    vault?: bigint | (() => bigint);
    prices?: bigint[];
    quotes?: Quote[];
    sends?: SendMode[];
    ledger?: (since: number, now: number, sentAt: number) => LedgerRow[];
    isolated?: boolean;
    posSide?: Side;
    agent?: boolean;
    dryRun?: boolean;
    testnetHl?: boolean;
    /** Shared with another rig to play two reserves on one HyperCore address; default: this rig's own. */
    book?: AccountBook;
    name?: string; // the reserve's address in events
  } = {},
) {
  let now = T0;
  let r = o.reserve ?? reserveAccount();
  let sentAt = 0;
  let landAt = Infinity;
  const prices = [...(o.prices ?? [99n * E8])];
  const quotes = [...(o.quotes ?? [QUOTE])];
  const modes = [...(o.sends ?? [])];
  const withdrawable = [10, 30];
  const next = <T>(q: T[]) => (q.length > 1 ? q.shift()! : q[0]); // the last value repeats
  const events: EmitInput[] = [];
  const logs: RescueLogLine[] = [];
  const sends: { amount: bigint; maxFee: bigint; priceE8: bigint }[] = [];
  const agentCalls: unknown[][] = [];
  const rescuer = new Rescuer(CFG, {
    chain: {
      readReserve: async () => {
        if (now >= landAt) [r, landAt] = [{ ...r, lastRescueTs: BigInt(Math.floor(landAt / 1000)) }, Infinity];
        return r;
      },
      vaultBalance: async () => (typeof o.vault === "function" ? o.vault() : (o.vault ?? 200n * USDC)),
      sendRescue: async ({ amount, maxFee, update }) => {
        sends.push({ amount, maxFee, priceE8: update.priceE8 });
        sentAt = now;
        now += 400;
        const mode = modes.shift() ?? "ok";
        if (mode === "land") r = { ...r, lastRescueTs: BigInt(Math.floor(now / 1000)) };
        if (mode === "late") landAt = now + 500;
        if (mode !== "ok") throw new Error(`send ${mode}`);
        return { sig: "SIG", pythTxs: ["P1", "SIG"] };
      },
    },
    price: {
      latest: async () => {
        now += 50;
        return { data: ["AA=="], priceE8: next(prices), publishTime: Math.floor(now / 1000) };
      },
    },
    quoteFee: async (amount) => {
      const q = next(quotes);
      return { ...q, maxFee: maxFeeFor(amount, q.bps, q.forwardFeeHigh) };
    },
    hl: {
      position: async () => ({ pos: null, withdrawable: next(withdrawable) }),
      ledger: async (_user, since) => (o.ledger ?? creditAfter3s)(since, now, sentAt),
    },
    agent:
      o.agent === false
        ? undefined
        : {
            addIsolatedMargin: async (coin: string, side: Side, usdc: number) => {
              agentCalls.push(["add", coin, side, usdc]);
              now += 200;
              return null;
            },
            shrink: async (coin: string, side: Side, size: number, fraction: number, mark: number) => {
              agentCalls.push(["shrink", coin, side, size, fraction, mark]);
              return null;
            },
          },
    emit: (e) => events.push(e),
    book: o.book ?? new AccountBook(),
    appendLog: (l) => logs.push(l),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    dryRun: o.dryRun ?? false,
    testnetHl: o.testnetHl,
  });
  const alarm = (advanceMs = 0) =>
    rescuer.onAlarm({
      reserve: o.name ?? "R",
      pos: {
        coin: "SOL",
        side: o.posSide ?? "long",
        size: 2,
        entryPx: 120,
        liqPx: 95,
        isolated: o.isolated ?? true,
        leverage: 5,
        marginUsed: 40,
        positionValue: 200,
      },
      mark: 99,
      decision: { rescue: true, distance: 0.01, alarm: 0.014, alarmPrice: 99 },
      t: (now += advanceMs),
    });
  const of = (type: string) => events.filter((e) => e.type === type);
  return { alarm, events, logs, sends, agentCalls, of, now: () => now, rescuer };
}

test("one alarm: rescue_sent, solana_confirmed, hl_credited, margin_added in order, one log line with t0..t4", async () => {
  const g = rig();
  await g.alarm();
  const timed = g.events.filter((e) => STEPS.includes(String(e.type)));
  assert.deepEqual(
    timed.map((e) => e.type),
    STEPS.slice(1),
  );
  let prev = T0;
  for (const e of timed) {
    assert.ok(e.t! > prev, `${e.type} after the previous step`);
    assert.equal(e.secondsSinceAlarm, (e.t! - T0) / 1000);
    prev = e.t!;
  }
  assert.equal(g.logs.length, 1);
  const [line] = g.logs;
  assert.deepEqual(Object.keys(line.t).sort(), [...STEPS].sort());
  assert.equal(line.t.alarm, T0);
  for (const e of timed) assert.equal(line.t[e.type as keyof typeof line.t], e.t);
  assert.equal(line.secondsSinceAlarm.margin_added, (line.t.margin_added! - T0) / 1000);
  assert.deepEqual([line.sig, line.margin, line.credited, line.error], ["SIG", "isolated", 49.9, undefined]);
});

test("amount is min(vault, maxPerRescue, hourlyLeft); maxFee is maxFeeFor the quote, clamped to the cap", async () => {
  const cases: [ReserveAccount, bigint, bigint][] = [
    [reserveAccount(), 30n * USDC, 30n * USDC], // vault
    [reserveAccount(), 200n * USDC, 50n * USDC], // maxPerRescue
    // hourly: 20 left, less the fee room ceil(20 USDC × 500 / 10 500)
    [reserveAccount({}, { windowStart: NOW_S - 100n, windowSpent: 80n * USDC }), 200n * USDC, 20n * USDC - 952_381n],
  ];
  for (const [reserve, vault, want] of cases) {
    const g = rig({ reserve, vault });
    await g.alarm();
    assert.equal(g.sends[0].amount, want);
    assert.equal(g.sends[0].maxFee, maxFeeFor(want, QUOTE.bps, QUOTE.forwardFeeHigh));
    assert.equal(g.of("rescue_sent")[0].fast, true);
    assert.equal(g.logs[0].amount, want.toString());
  }
  // An old window no longer counts.
  const old = rig({ reserve: reserveAccount({}, { windowStart: NOW_S - 3600n, windowSpent: 100n * USDC }) });
  await old.alarm();
  assert.equal(old.sends[0].amount, 50n * USDC);

  const capped = rig({ quotes: [{ bps: 1, forwardFeeHigh: 2_000_000n }] });
  await capped.alarm();
  assert.equal(capped.sends[0].maxFee, USDC);
  assert.equal(capped.of("rescue_sent")[0].fast, false);
  assert.equal(capped.logs[0].fast, false);
});

/** The program's rule: max_fee * 10 000 <= amount * 500. */
const feeShareOk = (s: { amount: bigint; maxFee: bigint }) => s.maxFee * 10_000n <= s.amount * 500n;

test("maxFee is clamped to 5% of the amount", async () => {
  const g = rig({ vault: 8n * USDC, quotes: [{ bps: 1, forwardFeeHigh: 350_000n }] });
  await g.alarm();
  assert.deepEqual(g.sends, [{ amount: 8n * USDC, maxFee: 400_000n, priceE8: 99n * E8 }]);
  assert.ok(feeShareOk(g.sends[0]));
  assert.equal(g.of("rescue_sent")[0].fast, true); // 0.4 still covers the unpadded fast fee, 0.3508
});

test("skips with fee_share when 5% is under the forward fee, then tries the opt-in shrink", async () => {
  const g = rig({ vault: 3n * USDC });
  await g.alarm();
  assert.equal(g.sends.length, 0);
  assert.deepEqual(
    g.of("rescue_skipped").map((e) => [e.reason, e.amount, e.shareCap, e.forwardFeeHigh]),
    [["fee_share", 3n * USDC, 150_000n, QUOTE.forwardFeeHigh]],
  );
  assert.deepEqual([g.agentCalls, g.logs], [[], []]);

  const optIn = rig({ reserve: reserveAccount({ shrinkOptIn: true }), vault: 3n * USDC });
  await optIn.alarm();
  assert.deepEqual([optIn.sends.length, optIn.of("shrunk").length], [0, 1]);
  assert.deepEqual(optIn.agentCalls[0], ["shrink", "SOL", "long", 2, 0.25, 99]);
});

test("a fee_share skip on a retry still finds a send that landed late", async () => {
  const g = rig({ sends: ["late"], quotes: [QUOTE, { bps: 1, forwardFeeHigh: 3n * USDC }] });
  await g.alarm();
  assert.equal(g.sends.length, 1);
  assert.equal(g.of("solana_confirmed")[0].landed, "reread");
  assert.equal(g.of("rescue_skipped").length, 0);
  assert.equal(g.logs[0].error, undefined);
  assert.equal(g.of("margin_added").length, 1);
});

test("amount + maxFee fits hourlyLeft", async () => {
  // The quote (~1.08 USDC) is over 5%, so the share rule sets maxFee unless the cap binds. 20 USDC; 21 000 020, where
  // rounding the fee room down would overshoot by one; a 0.1 USDC cap that binds.
  const cases: [bigint, bigint][] = [
    [20n * USDC, USDC],
    [21_000_020n, 2n * USDC],
    [20n * USDC, 100_000n],
  ];
  for (const [hourlyLeft, maxFeeCap] of cases) {
    const windowSpent = 100n * USDC - hourlyLeft;
    const reserve = reserveAccount({ maxFeeCap }, { windowStart: NOW_S - 100n, windowSpent });
    const g = rig({ reserve, quotes: [{ bps: 1, forwardFeeHigh: 900_000n }] });
    await g.alarm();
    const [s] = g.sends;
    assert.ok(s.amount + s.maxFee <= hourlyLeft, `${hourlyLeft}: ${s.amount} + ${s.maxFee}`);
    assert.ok(feeShareOk(s) && s.maxFee <= maxFeeCap);
  }
});

test("a retry re-quotes the fee and fetches a new price", async () => {
  const q2 = { bps: 2, forwardFeeHigh: 300_000n };
  const g = rig({ sends: ["throw"], prices: [99n * E8, 98n * E8], quotes: [QUOTE, q2] });
  await g.alarm();
  assert.equal(g.sends.length, 2);
  assert.deepEqual(
    g.sends.map((s) => s.priceE8),
    [99n * E8, 98n * E8],
  );
  assert.equal(g.sends[0].maxFee, maxFeeFor(50n * USDC, QUOTE.bps, QUOTE.forwardFeeHigh));
  assert.equal(g.sends[1].maxFee, maxFeeFor(50n * USDC, q2.bps, q2.forwardFeeHigh));
  assert.equal(g.logs.length, 1);
  assert.equal(g.logs[0].maxFee, g.sends[1].maxFee.toString());
});

test("one transfer in flight: concurrent alarms, on-chain cooldown, three failures, a landed retry", async () => {
  const twice = rig();
  await Promise.all([twice.alarm(), twice.alarm()]);
  assert.equal(twice.sends.length, 1);

  const cooling = rig({ reserve: reserveAccount({}, { lastRescueTs: NOW_S - 10n }) });
  await cooling.alarm();
  const said = cooling.events.filter((e) => e.type !== "backup"); // the backup snapshot follows every alarm
  assert.deepEqual([cooling.sends.length, said.length], [0, 0]);

  const failing = rig({ sends: ["throw", "throw", "throw"] });
  await failing.alarm();
  assert.equal(failing.sends.length, 3);
  assert.equal(failing.of("rescue_failed").length, 1);
  assert.equal(failing.of("hl_credited").length, 0);
  assert.equal(failing.logs.length, 1);
  assert.equal(failing.logs[0].error, "send throw");
  assert.equal(failing.logs[0].t.solana_confirmed, undefined);

  const landed = rig({ sends: ["land"] });
  await landed.alarm();
  assert.equal(landed.sends.length, 1);
  assert.equal(landed.of("solana_confirmed")[0].landed, "reread");
  assert.equal(landed.of("margin_added").length, 1);
  assert.equal(landed.logs.length, 1);
  assert.deepEqual(Object.keys(landed.logs[0].t).sort(), [...STEPS].sort());
});

test("a send that lands after the re-read: a recovered price still finds it, and the credit allows the first fee", async () => {
  const recovered = rig({ sends: ["late"], prices: [99n * E8, 101n * E8] });
  await recovered.alarm();
  assert.equal(recovered.sends.length, 1);
  assert.equal(recovered.of("solana_confirmed")[0].landed, "reread");
  assert.equal(recovered.of("rescue_skipped").length, 0);
  assert.equal(recovered.logs[0].error, undefined);
  assert.equal(recovered.of("margin_added").length, 1);

  // Attempt 1 (larger fee) lands late; attempt 2 (smaller fee) throws. Its credit is net of attempt 1's fee and
  // arrives 3 s after the first send.
  const big = { bps: 2, forwardFeeHigh: 300_000n };
  const net1 = Number(50n * USDC - maxFeeFor(50n * USDC, big.bps, big.forwardFeeHigh)) / 1e6;
  const first = T0 + 50; // the fake Hermes takes 50 ms
  const g = rig({
    sends: ["late", "throw"],
    quotes: [big, QUOTE],
    ledger: (_since, now) => (now >= first + 3000 ? [{ time: first + 3000, type: "deposit", usdc: net1 }] : []),
  });
  await g.alarm();
  assert.equal(g.sends.length, 2);
  assert.equal(g.of("hl_credited")[0].usdc, net1);
  assert.equal(g.logs[0].t.rescue_sent, first);
  assert.equal(g.logs[0].attempts, 2);
});

test("a position on the side the reserve does not protect is an error: no send, top-up or shrink", async () => {
  for (const vault of [200n * USDC, 0n]) {
    const g = rig({ reserve: reserveAccount({ shrinkOptIn: true }), vault, posSide: "short" });
    await g.alarm();
    assert.deepEqual([g.sends.length, g.agentCalls.length, g.logs.length], [0, 0, 0]);
    assert.match(String(g.of("error")[0]?.error), /reserve protects a long, position is short/);
  }
});

test("price guard at the tolerance edge (the program's vectors): not crossed sends nothing", async () => {
  const cases: [number, bigint, boolean][] = [
    [SIDE_LONG, 10_050_000_000n, true],
    [SIDE_LONG, 10_051_000_000n, false],
    [SIDE_SHORT, 9_950_000_000n, true],
    [SIDE_SHORT, 9_949_000_000n, false],
  ];
  for (const [side, priceE8, fires] of cases) {
    assert.equal(alarmCrossed(side, priceE8, 100n * E8, 50), fires);
    const posSide = side === SIDE_LONG ? "long" : "short";
    const g = rig({ reserve: reserveAccount({ side }), prices: [priceE8], posSide });
    await g.alarm();
    assert.equal(g.sends.length, fires ? 1 : 0, `side ${side} price ${priceE8}`);
    assert.equal(g.of("rescue_skipped").length, fires ? 0 : 1);
    if (!fires) assert.equal(g.logs.length, 0);
  }
});

test("credit watch ignores older, smaller and other rows; times out after 120 s with an error line", async () => {
  const net = Number(50n * USDC - maxFeeFor(50n * USDC, QUOTE.bps, QUOTE.forwardFeeHigh)) / 1e6;
  const g = rig({
    ledger: (since, now, sentAt) => [
      { time: since - 1, type: "send", usdc: 100 },
      { time: sentAt, type: "deposit", usdc: net - 0.01 },
      { time: sentAt, type: "withdraw", usdc: 100 },
      ...(now >= sentAt + 2000 ? [{ time: sentAt + 2000, type: "cDeposit", usdc: net }] : []),
    ],
  });
  await g.alarm();
  const [credited] = g.of("hl_credited");
  assert.equal(credited.usdc, net);
  assert.equal(credited.t, g.logs[0].t.rescue_sent! + 2000);

  const silent = rig({ ledger: () => [] });
  await silent.alarm();
  assert.ok(silent.now() - T0 >= 120_000);
  assert.equal(silent.logs.length, 1);
  assert.match(silent.logs[0].error ?? "", /no HyperCore credit within 120 s/);
  assert.equal(silent.logs[0].t.hl_credited, undefined);
  assert.equal(silent.logs[0].t.margin_added, undefined);
  assert.equal(silent.of("margin_added").length, 0);
  assert.doesNotMatch(silent.logs[0].error ?? "", /mainnet state/);
  const testnet = rig({ ledger: () => [], testnetHl: true });
  await testnet.alarm();
  assert.match(testnet.logs[0].error ?? "", /no HyperCore credit within 120 s; .*mainnet state/);
});

test("top-up: isolated adds the credit once, cross needs no agent, isolated without an agent is an error", async () => {
  const iso = rig();
  await iso.alarm();
  assert.deepEqual(iso.agentCalls, [["add", "SOL", "long", 49.9]]);

  const cross = rig({ isolated: false });
  await cross.alarm();
  assert.deepEqual(cross.agentCalls, []);
  const [added] = cross.of("margin_added");
  assert.equal(added.margin, "cross");
  assert.equal(added.t, cross.of("hl_credited")[0].t);
  assert.equal(cross.logs[0].margin, "cross");

  const bare = rig({ agent: false });
  await bare.alarm();
  assert.equal(bare.of("margin_added").length, 0);
  assert.match(String(bare.of("error")[0]?.error), /no agent key/);
  assert.equal(bare.logs[0].margin, "none");
});

test("shrink: only opted in, with an agent and a spent reserve, at most once per 60 s, re-adds only when isolated", async () => {
  const optIn = reserveAccount({ shrinkOptIn: true });
  const g = rig({ reserve: optIn, vault: 0n });
  await g.alarm();
  assert.equal(g.of("reserve_empty").length, 1);
  assert.deepEqual(g.of("shrunk")[0].readdedUsdc, 20);
  assert.deepEqual(g.agentCalls, [
    ["shrink", "SOL", "long", 2, 0.25, 99],
    ["add", "SOL", "long", 20],
  ]);
  await g.alarm(T0 + 59_999 - g.now()); // the first shrink ran at T0; the agent fake then advanced the clock
  assert.equal(g.of("shrunk").length, 1);
  await g.alarm(1);
  assert.equal(g.of("shrunk").length, 2);

  const capped = rig({
    reserve: reserveAccount({ shrinkOptIn: true }, { windowStart: NOW_S, windowSpent: 100n * USDC }),
  });
  await capped.alarm();
  assert.deepEqual([capped.of("refused_cap").length, capped.of("shrunk").length, capped.sends.length], [1, 1, 0]);

  const cross = rig({ reserve: optIn, vault: 0n, isolated: false });
  await cross.alarm();
  assert.deepEqual(cross.agentCalls, [["shrink", "SOL", "long", 2, 0.25, 99]]);
  assert.equal(cross.of("shrunk")[0].readdedUsdc, 0);

  for (const g of [rig({ vault: 0n }), rig({ reserve: optIn, vault: 0n, agent: false }), rig({ reserve: optIn })]) {
    await g.alarm();
    assert.equal(g.of("shrunk").length, 0);
  }
});

test("dry run plans the rescue and sends, tops up, shrinks and logs nothing", async () => {
  const g = rig({ dryRun: true });
  await g.alarm();
  const [plan] = g.of("rescue_planned");
  assert.equal(plan.amount, 50n * USDC);
  assert.equal(plan.maxFee, maxFeeFor(50n * USDC, QUOTE.bps, QUOTE.forwardFeeHigh));
  assert.deepEqual([g.sends.length, g.agentCalls.length, g.logs.length], [0, 0, 0]);

  const empty = rig({ dryRun: true, reserve: reserveAccount({ shrinkOptIn: true }), vault: 0n });
  await empty.alarm();
  assert.deepEqual([empty.of("shrunk").length, empty.agentCalls.length], [0, 0]);
});

test("a paused reserve is an error and sends nothing", async () => {
  const g = rig({ reserve: reserveAccount({}, { paused: true }) });
  await g.alarm();
  assert.equal(g.sends.length, 0);
  assert.match(String(g.of("error")[0]?.error), /paused/);
});

test("ledger rows: a send counts only when it arrives at the trader", () => {
  const STRANGER = "0x0000000000000000000000000000000000000001";
  const rows = toLedgerRows(HL_USER, [
    { time: 1, delta: { type: "send", user: STRANGER, destination: HL_USER.toUpperCase(), usdc: "49.9" } },
    { time: 2, delta: { type: "send", user: HL_USER, destination: STRANGER, usdc: "60" } },
    { time: 3, hash: "0xab", delta: { type: "cDeposit", amount: "49.8" } },
  ]);
  assert.deepEqual(rows, [
    { time: 1, type: "send", usdc: 49.9 },
    { time: 3, hash: "0xab", type: "cDeposit", usdc: 49.8 },
  ]);
});

test("account book: a row is claimed once per address; without a hash, time + type + usdc name it", () => {
  const book = new AccountBook();
  const row = { time: 5, type: "send", usdc: 9.9 };
  assert.equal(book.claim(HL_USER, row), true);
  assert.equal(book.claim(HL_USER.toUpperCase().replace("0X", "0x"), { ...row }), false, "same row, any case");
  assert.equal(book.claim(HL_USER, { ...row, time: 6 }), true, "another row");
  assert.equal(book.claim("0x" + "cd".repeat(20), row), true, "another address");
  assert.equal(book.claim(HL_USER, { ...row, hash: "0x1" }), true);
  assert.equal(book.claim(HL_USER, { ...row, hash: "0x2" }), true, "equal rows with their own hashes");
  assert.equal(book.noteRescued(HL_USER, "A", 5n), 5n);
  assert.equal(book.noteRescued(HL_USER, "B", 7n), 12n);
  assert.equal(book.noteRescued(HL_USER, "A", 6n), 13n, "a fresh read replaces the reserve's total");
});

test("Hermes expo to 1e8 (the program's to_e8 vectors) and the order price rounding", () => {
  assert.equal(toE8(7_113_467_945n, -8), 7_113_467_945n);
  assert.equal(toE8(71_134_679_450n, -9), 7_113_467_945n);
  assert.equal(toE8(7_113n, 0), 711_300_000_000n);
  assert.equal(toE8(711_346n, -4), 7_113_460_000n);
  assert.equal(roundPx(71.13467, 2), "71.135"); // 5 significant figures, 6 - 2 - 1 decimals
  assert.equal(roundPx(0.123456, 0), "0.12346");
  assert.equal(roundPx(97_123.4, 5), "97123");
});

test("agent-check refuses to start without the testnet key or off testnet", () => {
  const cwd = mkdtempSync(join(tmpdir(), "talos-agent-check-"));
  const script = fileURLToPath(new URL("../../keeper/src/agent-check.ts", import.meta.url));
  // Only PATH, and dotenv pointed at a missing file, so a real .env never reaches the child.
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      env: { PATH: process.env.PATH ?? "", DOTENV_CONFIG_PATH: join(cwd, "missing.env"), ...env },
    });
  const noKey = run({});
  assert.notEqual(noKey.status, 0);
  assert.match(noKey.stderr, /HL_TESTNET_MAIN_PRIVATE_KEY/);
  const mainnet = run({ HL_TESTNET_MAIN_PRIVATE_KEY: "0x" + "11".repeat(32), HL_NETWORK: "mainnet" });
  assert.notEqual(mainnet.status, 0);
  assert.match(mainnet.stderr, /testnet only/);
});

test("testnet: stops short of Hyperliquid's $1,000 lifetime credit cap per address; mainnet has no such limit", async () => {
  const near = rig({ reserve: reserveAccount({}, { totalRescued: 930n * USDC }), testnetHl: true });
  await near.alarm();
  assert.deepEqual(
    near.sends.map((s) => s.amount),
    [20n * USDC],
  ); // 950 - 930, under the 50 per rescue

  const spent = rig({ reserve: reserveAccount({}, { totalRescued: 950n * USDC }), testnetHl: true });
  await spent.alarm();
  assert.equal(spent.sends.length, 0);
  assert.equal(spent.of("refused_cap")[0].testnetLifetimeLeft, 0n);

  const over = rig({ reserve: reserveAccount({}, { totalRescued: 1_000n * USDC }), testnetHl: true });
  await over.alarm();
  assert.equal(over.sends.length, 0);
  assert.equal(over.of("refused_cap")[0].testnetLifetimeLeft, 0n); // clamped, never negative

  const main = rig({ reserve: reserveAccount({}, { totalRescued: 5_000n * USDC }) });
  await main.alarm();
  assert.equal(main.sends[0].amount, 50n * USDC);
});

test("two reserves on one address: each rescue claims its own credit row, never its sibling's", async () => {
  // SOL and BTC crash together: both rescues watch the same ledger, where two equal credits land.
  const book = new AccountBook();
  const both = (_since: number, now: number, sentAt: number): LedgerRow[] =>
    sentAt && now >= sentAt + 3000
      ? [
          { time: sentAt + 3000, hash: "0xaa", type: "send", usdc: 49.9 },
          { time: sentAt + 3001, hash: "0xbb", type: "send", usdc: 49.9 },
        ]
      : [];
  const [sol, btc] = [rig({ book, name: "SOL", ledger: both }), rig({ book, name: "BTC", ledger: both })];
  await Promise.all([sol.alarm(), btc.alarm()]);
  assert.deepEqual(
    [sol, btc].map((g) => g.of("margin_added").length),
    [1, 1],
  );
  assert.deepEqual(
    [sol, btc].map((g) => g.agentCalls),
    [[["add", "SOL", "long", 49.9]], [["add", "SOL", "long", 49.9]]],
  );
  const rows = [sol, btc].map((g) => g.of("hl_credited")[0].t! - g.logs[0].t.rescue_sent!);
  assert.deepEqual([...rows].sort(), [3000, 3001], "each took a different row");

  // Only one credit has landed: one rescue takes it, the other keeps waiting and never tops up with it.
  const one = new AccountBook();
  const single = (_since: number, now: number, sentAt: number): LedgerRow[] =>
    sentAt && now >= sentAt + 3000 ? [{ time: T0 + 3450, hash: "0xcc", type: "send", usdc: 49.9 }] : [];
  const [a, b] = [rig({ book: one, ledger: single }), rig({ book: one, ledger: single })];
  await Promise.all([a.alarm(), b.alarm()]);
  const credited = [a, b].map((g) => g.of("hl_credited").length);
  assert.deepEqual([...credited].sort(), [0, 1]);
  const waiting = credited[0] ? b : a;
  assert.equal(waiting.agentCalls.length, 0);
  assert.match(waiting.logs[0].error ?? "", /no HyperCore credit within 120 s/);
});

test("credit watch ignores a row worth more than the rescue: a sibling's bigger credit is not this one", async () => {
  const g = rig({
    reserve: reserveAccount({ maxPerRescue: 10n * USDC }),
    ledger: (_since, now, sentAt) =>
      sentAt && now >= sentAt + 3000
        ? [
            { time: sentAt + 3000, type: "send", usdc: 49.9 }, // the 50 USDC sibling's
            ...(now >= sentAt + 5000 ? [{ time: sentAt + 5000, type: "send", usdc: 9.9 }] : []),
          ]
        : [],
  });
  await g.alarm();
  assert.equal(g.sends[0].amount, 10n * USDC);
  assert.equal(g.of("hl_credited")[0].usdc, 9.9);
});

test("testnet: the lifetime cap counts every reserve the keeper has read on the address", async () => {
  const book = new AccountBook();
  const sol = rig({ book, name: "SOL", reserve: reserveAccount({}, { totalRescued: 600n * USDC }), testnetHl: true });
  await sol.rescuer.backup("SOL");
  assert.equal(sol.of("backup")[0].testnetLifetimeLeft, 350n * USDC);
  const btc = rig({ book, name: "BTC", reserve: reserveAccount({}, { totalRescued: 330n * USDC }), testnetHl: true });
  await btc.alarm();
  assert.deepEqual(
    btc.sends.map((s) => s.amount),
    [20n * USDC],
  ); // 950 - 600 - 330
  const alone = rig({ reserve: reserveAccount({}, { totalRescued: 330n * USDC }), testnetHl: true });
  await alone.alarm();
  assert.equal(alone.sends[0].amount, 50n * USDC, "another book's reserves don't count");
});

test("backup: the terminal gets the reserve and its limits, once per change", async () => {
  const g = rig({ reserve: reserveAccount({}, { totalRescued: 900n * USDC }), vault: 37n * USDC, testnetHl: true });
  await g.rescuer.backup("RES");
  await g.rescuer.backup("RES"); // nothing changed: no second line
  const [b, ...more] = g.of("backup");
  assert.equal(more.length, 0);
  assert.equal(b.reserve, "RES");
  assert.equal(b.vault, 37n * USDC);
  assert.equal(b.testnetLifetimeLeft, 50n * USDC);
  assert.equal(typeof b.shrinkOptIn, "boolean");
  let vault = 37n * USDC;
  const moving = rig({ vault: () => vault });
  await moving.rescuer.backup("RES");
  vault = 27n * USDC; // a rescue went out
  await moving.rescuer.backup("RES");
  assert.deepEqual(
    moving.of("backup").map((e) => e.vault),
    [37n * USDC, 27n * USDC],
  );

  const main = rig();
  await main.rescuer.backup("RES");
  assert.equal(main.of("backup")[0].testnetLifetimeLeft, undefined); // mainnet has no lifetime limit
});
