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
import type { WatchConfig } from "../../keeper/src/config.js";
import type { EmitInput } from "../../keeper/src/events.js";
import type { LedgerRow } from "../../keeper/src/hl.js";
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
    ...over,
  };
}

type SendMode = "ok" | "throw" | "land"; // land: the rescue lands on chain, then our side throws
type Quote = typeof QUOTE;

/** By default the credit row appears 3 s after the send, on the venue's clock. */
const creditAfter3s = (_since: number, now: number, sentAt: number): LedgerRow[] =>
  sentAt && now >= sentAt + 3000 ? [{ time: sentAt + 3000, type: "send", usdc: 49.9 }] : [];

function rig(
  o: {
    reserve?: ReserveAccount;
    vault?: bigint;
    prices?: bigint[];
    quotes?: Quote[];
    sends?: SendMode[];
    ledger?: (since: number, now: number, sentAt: number) => LedgerRow[];
    isolated?: boolean;
    agent?: boolean;
    dryRun?: boolean;
  } = {},
) {
  let now = T0;
  let r = o.reserve ?? reserveAccount();
  let sentAt = 0;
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
      readReserve: async () => r,
      vaultBalance: async () => o.vault ?? 200n * USDC,
      sendRescue: async ({ amount, maxFee, update }) => {
        sends.push({ amount, maxFee, priceE8: update.priceE8 });
        sentAt = now;
        now += 400;
        const mode = modes.shift() ?? "ok";
        if (mode === "land") r = { ...r, lastRescueTs: BigInt(Math.floor(now / 1000)) };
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
    appendLog: (l) => logs.push(l),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    dryRun: o.dryRun ?? false,
  });
  const alarm = (advanceMs = 0) =>
    rescuer.onAlarm({
      reserve: "R",
      pos: {
        coin: "SOL",
        side: "long",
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
  return { alarm, events, logs, sends, agentCalls, of, now: () => now };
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
    [reserveAccount({}, { windowStart: NOW_S - 100n, windowSpent: 80n * USDC }), 200n * USDC, 20n * USDC], // hourly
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
  assert.deepEqual([cooling.sends.length, cooling.events.length], [0, 0]);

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

test("price guard at the tolerance edge (the program's vectors): not crossed sends nothing", async () => {
  const cases: [number, bigint, boolean][] = [
    [SIDE_LONG, 10_050_000_000n, true],
    [SIDE_LONG, 10_051_000_000n, false],
    [SIDE_SHORT, 9_950_000_000n, true],
    [SIDE_SHORT, 9_949_000_000n, false],
  ];
  for (const [side, priceE8, fires] of cases) {
    assert.equal(alarmCrossed(side, priceE8, 100n * E8, 50), fires);
    const g = rig({ reserve: reserveAccount({ side }), prices: [priceE8] });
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
