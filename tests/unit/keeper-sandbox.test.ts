// Keeper judge sandbox over fakes: crash/reset prices and the alarm they cause, the /crash /reset /price routes, dry
// run sends nothing, the devnet-only config gate and genesis check, MockPrice decoding, the sandbox rescue and the
// simulated cut once the reserve is spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { decide, floorFor } from "../../sdk/src/alarm.js";
import {
  DISC,
  SIDE_LONG,
  USDC_MINT_MAINNET,
  coinFeed,
  reservePda,
  type ReserveAccount,
} from "../../sdk/src/program.js";
import { loadConfig, type SandboxConfig, type WatchConfig } from "../../keeper/src/config.js";
import { startEvents, type EmitInput } from "../../keeper/src/events.js";
import {
  Rescuer,
  SANDBOX_NOTE,
  SHRINK_FRACTION,
  SHRINK_GAP_MS,
  SIM_CUT_NOTE,
  type RescueLogLine,
} from "../../keeper/src/rescue.js";
import type { ForwardStatus } from "../../sdk/src/cctp.js";
import { DEVNET_GENESIS, Sandbox, assertDevnet, mockPriceSource, sandboxRoutes } from "../../keeper/src/sandbox.js";
import { Watcher } from "../../keeper/src/watch.js";
import { AccountBook } from "../../keeper/src/book.js";

const OWNER = "11111111111111111111111111111112";
const HL_USER = "0x5632c831ae74093163f171e122199a244749e78e";
const RESERVE = reservePda(new PublicKey(OWNER), HL_USER, coinFeed("SOL"));
const LONG: SandboxConfig = { side: "long", liqPx: 60, startPrice: 75 };
const SHORT: SandboxConfig = { side: "short", liqPx: 90, startPrice: 75 };
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const USDC = 1_000_000n;
const E8 = 100_000_000n;
const round4 = (x: number) => Number(x.toFixed(4));
const cfgOf = (sandbox: SandboxConfig): WatchConfig => ({ owner: OWNER, hlUser: HL_USER, coin: "SOL", sandbox });

function sandbox(s: SandboxConfig = LONG, dryRun = false) {
  const events: EmitInput[] = [];
  const sent: TransactionInstruction[] = [];
  const emit = (e: EmitInput) => events.push(e);
  const sb = new Sandbox(cfgOf(s), {
    reserve: RESERVE,
    signer: PublicKey.default,
    send: async (ix) => (sent.push(ix), "SIG"),
    emit,
    dryRun,
  });
  return { sb, events, sent, emit };
}

test("crash puts the price inside the alarm on the danger side and the next tick alarms with no warm-up", async () => {
  for (const s of [LONG, SHORT]) {
    const { sb, events, emit } = sandbox(s);
    const d = floorFor("SOL") / 2;
    const want = round4(s.liqPx * (s.side === "long" ? 1 + d : 1 - d));
    assert.deepEqual(await sb.crash(), { reserve: RESERVE.toBase58(), price: want });
    assert.ok(s.side === "long" ? want > s.liqPx : want < s.liqPx, "still short of liquidation");
    const dec = decide({ side: s.side, mark: want, liqPx: s.liqPx, sigma: 0, coin: "SOL" });
    assert.ok(dec.rescue && dec.distance < dec.alarm, `${s.side}: past the alarm`);

    let alarms = 0;
    const w = new Watcher(cfgOf(s), {
      read: sb.read,
      emit,
      dryRun: false,
      sandbox: true,
      onAlarm: async () => void alarms++,
    });
    await w.tick();
    const tick = events.find((e) => e.type === "tick")!;
    assert.deepEqual([tick.mark, tick.sigma], [want, 0]);
    assert.equal(events.filter((e) => e.type === "alarm").length, 1);
    assert.equal(alarms, 1);
  }
});

test("reset returns the price and the simulated mark to startPrice, and the alarm clears", async () => {
  const { sb, events, emit } = sandbox();
  const w = new Watcher(cfgOf(LONG), { read: sb.read, emit, dryRun: false, sandbox: true });
  await sb.crash();
  await w.tick();
  assert.deepEqual(await sb.reset(), { reserve: RESERVE.toBase58(), price: 75 });
  assert.equal(sb.price, 75);
  assert.equal((await sb.read()).mark, 75);
  await w.tick();
  assert.deepEqual(
    events.filter((e) => String(e.type).startsWith("alarm")).map((e) => e.type),
    ["alarm", "alarm_cleared"],
  );
});

test("routes: /price validates, /crash and /reset move the price, CORS on every response", async () => {
  const { sb } = sandbox(LONG, true);
  const ev = await startEvents(0, join(mkdtempSync(join(tmpdir(), "talos-sandbox-")), "e.jsonl"), sandboxRoutes([sb]));
  const base = `http://127.0.0.1:${ev.port}`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const body of [{}, { price: 0 }, { price: -1 }, { price: "abc" }, { price: "75" }, { price: true }]) {
      const r = await post("/price", body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.ok(((await r.json()) as { error: string }).error);
    }
    assert.equal(sb.price, 75, "a refused price changes nothing");
    const ok = await post("/price", { price: 70 });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await ok.json(), { reserve: RESERVE.toBase58(), price: 70 });
    assert.deepEqual(await (await post("/crash", {})).json(), { reserve: RESERVE.toBase58(), price: 60.42 });
    const reset = await post("/reset", { reserve: RESERVE.toBase58() });
    assert.deepEqual([reset.status, ((await reset.json()) as { price: number }).price], [200, 75]);
    assert.equal((await post("/crash", { reserve: OWNER })).status, 400);
    const pre = await fetch(base + "/price", { method: "OPTIONS" });
    assert.deepEqual([pre.status, pre.headers.get("access-control-allow-origin")], [204, "*"]);
  } finally {
    await ev.close();
  }
  await assert.rejects(sandboxRoutes([])["/crash"]({}, { ip: "127.0.0.1" }), /no sandbox position/);
});

test("dry run sends no transaction; live sends one set-price per press with the price in 1e8", async () => {
  const dry = sandbox(LONG, true);
  await dry.sb.setPrice(70);
  await dry.sb.crash();
  await dry.sb.reset();
  assert.equal(dry.sent.length, 0);
  assert.deepEqual(
    dry.events.map((e) => [e.type, e.price, e.reset ?? false]),
    [
      ["sandbox_price", 70, false],
      ["sandbox_price", 60.42, false],
      ["sandbox_price", 75, true], // only the reset says so: a page replaying the stream closes the moment on it
    ],
  );

  const live = sandbox();
  await live.sb.setPrice(70.12345678);
  await live.sb.crash();
  assert.equal(live.sent.length, 2);
  assert.deepEqual(
    live.sent.map((ix) => [[...ix.data.subarray(0, 8)], ix.data.readBigUInt64LE(8)]),
    [
      [[...DISC.sandboxSetPrice], 7_012_345_678n],
      [[...DISC.sandboxSetPrice], 6_042_000_000n],
    ],
  );
  assert.ok(live.sent[0].keys[1].pubkey.equals(RESERVE));
  await assert.rejects(live.sb.setPrice(NaN), /price/);
  assert.equal(live.sent.length, 2);
});

test("overlapping presses send one at a time, so the mark ends on the price that landed last", async () => {
  const landed: bigint[] = [];
  let first = true;
  const sb = new Sandbox(cfgOf(LONG), {
    reserve: RESERVE,
    signer: PublicKey.default,
    send: async (ix) => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 20)); // the first press confirms slowly
      }
      landed.push(ix.data.readBigUInt64LE(8));
      return "SIG";
    },
    emit: () => {},
    dryRun: false,
  });
  await Promise.all([sb.crash(), sb.reset()]);
  assert.deepEqual(landed, [6_042_000_000n, 7_500_000_000n]);
  assert.equal(sb.price, 75);
});

test("config: sandbox needs cluster devnet and testnetHl; bad fields fail; genesis check", async () => {
  const dir = mkdtempSync(join(tmpdir(), "talos-sandbox-config-"));
  const write = (c: unknown) => {
    const p = join(dir, `${Math.random()}.json`);
    writeFileSync(p, JSON.stringify(c));
    return p;
  };
  const example = JSON.parse(
    readFileSync(new URL("../../keeper/config.sandbox.example.json", import.meta.url), "utf8"),
  );
  const good = { ...example, positions: [{ ...example.positions[0], owner: OWNER, hlUser: HL_USER }] };
  const cfg = loadConfig(write(good));
  assert.equal(cfg.cluster, "devnet");
  // The example ships realistic SOL numbers (the film and the landing show SOL near $192).
  assert.deepEqual(cfg.positions[0].sandbox, { side: "long", liqPx: 175, startPrice: 192, marginUsdc: 100 });
  assert.deepEqual(loadConfig(write(sb({ size: 2 }))).positions[0].sandbox, { ...LONG, size: 2 });
  // marginUsdc reaches the position (it used to be dropped here, so every credit used the 10 USDC default).
  assert.deepEqual(loadConfig(write(sb({ marginUsdc: 100 }))).positions[0].sandbox, { ...LONG, marginUsdc: 100 });

  function sb(o: object) {
    return { ...good, positions: [{ ...good.positions[0], sandbox: { ...LONG, ...o } }] };
  }
  const noCluster = { ...good };
  delete noCluster.cluster;
  const gate = /with sandbox need cluster "devnet" and testnetHl true/;
  const bad: [unknown, RegExp][] = [
    [noCluster, gate],
    [{ ...good, cluster: "mainnet" }, gate],
    [{ ...good, testnetHl: false }, gate],
    [{ ...good, cluster: "testnet" }, /config: cluster /],
    [sb({ side: "up" }), /sandbox\.side /],
    [sb({ liqPx: 0 }), /sandbox\.liqPx /],
    [sb({ startPrice: "75" }), /sandbox\.startPrice /],
    [sb({ startPrice: 55 }), /sandbox\.startPrice .*safe side/],
    [sb({ side: "short" }), /sandbox\.startPrice .*safe side/],
    [sb({ size: -1 }), /sandbox\.size /],
    [{ ...good, positions: [{ ...good.positions[0], sandbox: 1 }] }, /sandbox must be an object/],
    [{ ...good, positions: [good.positions[0], good.positions[0]] }, /with sandbox must hold one position/],
  ];
  bad.push([sb({ marginUsdc: 0 }), /sandbox.marginUsdc/]);
  for (const [c, msg] of bad) assert.throws(() => loadConfig(write(c)), msg);

  await assert.rejects(assertDevnet({ getGenesisHash: async () => MAINNET_GENESIS }), /not devnet/);
  await assert.doesNotReject(assertDevnet({ getGenesisHash: async () => DEVNET_GENESIS }));
});

function mockAccount(o: { disc?: readonly number[]; reserve?: PublicKey; priceE8?: bigint; time?: bigint } = {}) {
  const b = Buffer.alloc(56);
  Buffer.from(o.disc ?? DISC.mockPriceAccount).copy(b, 0);
  (o.reserve ?? RESERVE).toBuffer().copy(b, 8);
  b.writeBigUInt64LE(o.priceE8 ?? 6_042_000_000n, 40);
  b.writeBigInt64LE(o.time ?? 1_700_000_000n, 48);
  return b;
}

test("mockPriceSource decodes the reserve's MockPrice and rejects anything else", async () => {
  const src = (b: Buffer | null) => mockPriceSource(async () => b, RESERVE).latest("ignored");
  assert.deepEqual(await src(mockAccount()), { data: [], priceE8: 6_042_000_000n, publishTime: 1_700_000_000 });
  await assert.rejects(src(mockAccount({ disc: DISC.reserveAccount })), /not a MockPrice/);
  await assert.rejects(src(mockAccount({ reserve: new PublicKey(OWNER) })), /another reserve/);
  await assert.rejects(src(null), /not found/);
  await assert.rejects(src(mockAccount().subarray(0, 48)), /48 bytes/);
});

interface RescueOpts {
  vault?: bigint;
  mockTime?: bigint;
  shrinkOptIn?: boolean;
  dryRun?: boolean;
  withSimCut?: boolean;
  forwardFeeHigh?: bigint;
  /** Iris's forward state per poll (the last repeats): turns on the simulated credit (F-29). */
  forward?: (ForwardStatus | null)[];
}

/** A sandbox Rescuer over fakes, with an agent it must never call. The fake chain keeps the cooldown and hourly window
 *  as the program does, and the hourly cap fits one rescue, so the alarm after the cooldown is a refused cap. */
function sandboxRescue(o: RescueOpts = {}) {
  const clock = { now: 1_700_000_000_000 };
  let sentAt = 0;
  const events: EmitInput[] = [];
  const logs: RescueLogLine[] = [];
  const agentCalls: string[] = [];
  const hlPositionCalls: string[] = [];
  const sends: unknown[] = [];
  const nowS = () => BigInt(Math.floor(clock.now / 1000));
  const reserve = {
    mint: USDC_MINT_MAINNET,
    paused: false,
    windowStart: 0n,
    windowSpent: 0n,
    lastRescueTs: 0n,
    params: {
      pythFeedId: new Uint8Array(32),
      side: SIDE_LONG,
      alarmPriceE8: 61n * E8,
      priceToleranceBps: 50,
      maxPriceAgeSecs: 60,
      maxPerRescue: 50n * USDC,
      maxPerHour: 51n * USDC, // 50 USDC + 1 USDC fee room: one rescue spends the hour
      cooldownSecs: 30,
      maxFeeCap: USDC,
      shrinkOptIn: o.shrinkOptIn ?? true,
    },
  } as unknown as ReserveAccount; // only the fields the executor reads
  const emit = (e: EmitInput) => events.push(e);
  const { sb } = sandbox();
  const rescuer = new Rescuer(cfgOf(LONG), {
    book: new AccountBook(),
    chain: {
      readReserve: async () => reserve,
      vaultBalance: async () => o.vault ?? 200n * USDC,
      sendRescue: async (a) => {
        sends.push(a);
        sentAt = clock.now += 400;
        if (nowS() - reserve.windowStart >= 3600n) Object.assign(reserve, { windowStart: nowS(), windowSpent: 0n });
        reserve.windowSpent += a.amount + a.maxFee;
        reserve.lastRescueTs = nowS();
        return { sig: "SIG", pythTxs: [] };
      },
    },
    price: mockPriceSource(async () => mockAccount({ time: o.mockTime ?? nowS() }), RESERVE),
    quoteFee: async () => ({ bps: 1, forwardFeeHigh: o.forwardFeeHigh ?? 0n, maxFee: 5_000n }),
    hl: {
      position: async (u) => (hlPositionCalls.push(u), { pos: null, withdrawable: 0 }),
      ledger: async () =>
        sentAt && clock.now >= sentAt + 3000 ? [{ time: sentAt + 3000, type: "send", usdc: 49.995 }] : [],
    },
    agent: {
      addIsolatedMargin: async () => (agentCalls.push("add"), null),
      shrink: async () => (agentCalls.push("shrink"), null),
    },
    emit,
    appendLog: (l) => logs.push(l),
    now: () => clock.now,
    sleep: async (ms) => void (clock.now += ms),
    dryRun: o.dryRun ?? false,
    sandbox: true,
    ...((o.withSimCut ?? true) && { simCut: sb.cut }),
    ...(o.forward && {
      simCredit: {
        forward: async () => (o.forward!.length > 1 ? o.forward!.shift()! : o.forward![0]),
        topUp: sb.topUp,
      },
    }),
  });
  /** One alarm on the simulated position as it stands, `afterMs` after the last. */
  const alarm = async (afterMs = 0) => {
    clock.now += afterMs;
    const { pos, mark } = await sb.read();
    await rescuer.onAlarm({
      reserve: RESERVE.toBase58(),
      pos: { ...pos!, isolated: true }, // even an isolated-looking position gets no top-up: it is simulated
      mark,
      decision: decide({ side: "long", mark, liqPx: pos!.liqPx!, sigma: 0, coin: "SOL" }),
      t: clock.now,
    });
  };
  return { rescuer, sb, clock, alarm, emit, events, logs, agentCalls, hlPositionCalls, sends };
}

/** The steps in order; the backup snapshot that follows every alarm (Rescuer.backup) is the terminal's, not a step. */
const types = (events: EmitInput[]) => events.filter((e) => e.type !== "backup").map((e) => e.type);
const MOVE_1 = ["rescue_sent", "solana_confirmed", "hl_credited", "margin_added"];

test("a sandbox rescue tags rescue_sent, margin_added and its log line as sandbox, and never calls an agent", async () => {
  const h = sandboxRescue();
  await h.sb.crash();
  await h.alarm();
  const sent = h.events.find((e) => e.type === "rescue_sent");
  const added = h.events.find((e) => e.type === "margin_added");
  assert.ok(sent && added, JSON.stringify(types(h.events)));
  assert.equal(sent.sandbox, true);
  assert.deepEqual([added.sandbox, added.usdc, added.note, added.margin], [true, 49.995, SANDBOX_NOTE, undefined]);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].sandbox, true);
  assert.deepEqual(h.agentCalls, []);
});

test("backup first: a funded reserve with shrinkOptIn rescues and does not cut", async () => {
  const h = sandboxRescue();
  await h.sb.crash();
  await h.alarm();
  assert.deepEqual(types(h.events), MOVE_1);
  assert.deepEqual([h.sb.size, h.sb.liqPx], [1, 60]);
});

test("the cut runs only once the reserve is spent (empty vault or refused cap), and only with shrinkOptIn", async () => {
  const empty = sandboxRescue({ vault: 0n });
  await empty.alarm();
  assert.deepEqual(types(empty.events), ["reserve_empty", "shrunk"]);
  assert.deepEqual([empty.sends.length, empty.sb.size], [0, 1 - SHRINK_FRACTION]);

  const capped = sandboxRescue();
  await capped.sb.crash();
  await capped.alarm();
  await capped.alarm(31_000); // past the 30 s cooldown; the hour's cap is spent
  assert.deepEqual(types(capped.events), [...MOVE_1, "refused_cap", "shrunk"]);
  assert.deepEqual([capped.sends.length, capped.sb.size], [1, 1 - SHRINK_FRACTION]);

  for (const h of [sandboxRescue({ vault: 0n, shrinkOptIn: false }), sandboxRescue({ shrinkOptIn: false })]) {
    await h.sb.crash();
    await h.alarm();
    await h.alarm(31_000);
    assert.ok(!types(h.events).includes("shrunk"), JSON.stringify(types(h.events)));
    assert.equal(h.sb.size, 1);
  }
});

test("a rescue skipped for fee_share also falls through to the sandbox cut", async () => {
  const h = sandboxRescue({ forwardFeeHigh: 10n * USDC }); // over 5% of the 50 USDC rescue
  await h.sb.crash();
  await h.alarm();
  assert.deepEqual(types(h.events), ["rescue_skipped", "shrunk"]);
  assert.equal(h.events[0].reason, "fee_share");
  assert.deepEqual([h.sends.length, h.sb.size], [0, 1 - SHRINK_FRACTION]);
});

test("a mark at or past liqPx (POST /price) is already liquidated: no cut, liqPx unchanged", async () => {
  const h = sandboxRescue({ vault: 0n });
  await h.sb.setPrice(55);
  await h.alarm();
  assert.deepEqual(types(h.events), ["reserve_empty"]);
  assert.deepEqual([h.sb.size, h.sb.liqPx], [1, 60]);
  assert.equal(h.sb.cut(SHRINK_FRACTION, 60), null);
});

test("each cut is SHRINK_FRACTION of the remaining size, at most once per SHRINK_GAP_MS", async () => {
  const h = sandboxRescue({ vault: 0n });
  await h.alarm();
  await h.alarm(SHRINK_GAP_MS - 1000);
  assert.equal(h.sb.size, 1 - SHRINK_FRACTION, "a second alarm inside the gap does not cut");
  await h.alarm(1000);
  assert.equal(h.sb.size, (1 - SHRINK_FRACTION) ** 2);
  assert.deepEqual(
    h.events.filter((e) => e.type === "shrunk").map((e) => [e.sizeBefore, e.sizeAfter]),
    [
      [1, 0.75],
      [0.75, 0.5625],
    ],
  );
});

test("a cut moves liqPx away by 1/(1 - fraction), long and short; read() reports it; crash and reset follow", async () => {
  for (const s of [LONG, SHORT]) {
    const { sb } = sandbox(s, true);
    await sb.crash();
    const mark = sb.price;
    const before = Math.abs(mark - sb.liqPx);
    const r = sb.cut(SHRINK_FRACTION, mark)!;
    const want = round4(s.side === "long" ? mark - before / 0.75 : mark + before / 0.75);
    assert.deepEqual(r, { sizeBefore: 1, sizeAfter: 0.75, liqPx: want });
    assert.ok(Math.abs(Math.abs(mark - r.liqPx) / before - 4 / 3) < 1e-3, `${s.side}: distance grows by 4/3`);
    assert.ok(s.side === "long" ? r.liqPx < s.liqPx : r.liqPx > s.liqPx, `${s.side}: liqPx moves away`);
    const snap = await sb.read();
    assert.deepEqual([snap.pos!.liqPx, snap.pos!.size, snap.pos!.positionValue], [want, 0.75, 0.75 * mark]);
  }

  // SOL from the crash price: two cuts stay in the alarm, the third clears it.
  const { sb } = sandbox(LONG, true);
  await sb.crash();
  const inAlarm = () => decide({ side: "long", mark: sb.price, liqPx: sb.liqPx, sigma: 0, coin: "SOL" }).rescue;
  const seen = [1, 2, 3].map(() => (sb.cut(SHRINK_FRACTION, sb.price), inAlarm()));
  assert.deepEqual(seen, [true, true, false]);

  const liq = sb.liqPx;
  assert.equal(
    (await sb.crash()).price,
    round4(liq * (1 + floorFor("SOL") / 2)),
    "a crash after a cut uses the new liqPx",
  );
  await sb.reset();
  assert.deepEqual([sb.price, sb.size, sb.liqPx], [75, 1, 60]);
});

test("events in order over Watcher, Rescuer and Sandbox: Move 1, then refused_cap and a sandbox shrunk", async () => {
  const h = sandboxRescue();
  const w = new Watcher(cfgOf(LONG), {
    read: h.sb.read,
    emit: h.emit,
    dryRun: false,
    sandbox: true,
    onAlarm: h.rescuer.onAlarm,
  });
  await h.sb.crash();
  await w.tick(h.clock.now);
  h.clock.now += 31_000;
  await w.tick(h.clock.now); // price held past the alarm: the cooldown is over and the cap is spent
  const keep = types(h.events).filter((t) => !["watching", "tick"].includes(String(t)));
  assert.deepEqual(keep, ["alarm", ...MOVE_1, "refused_cap", "shrunk"]);
  const { type, reserve, ...rest } = h.events.find((e) => e.type === "shrunk")!;
  assert.deepEqual([type, reserve], ["shrunk", RESERVE.toBase58()]);
  assert.deepEqual(rest, {
    fraction: SHRINK_FRACTION,
    readdedUsdc: 0,
    sandbox: true,
    sizeBefore: 1,
    sizeAfter: 0.75,
    liqPx: h.sb.liqPx,
    note: SIM_CUT_NOTE,
  });
  assert.deepEqual([h.agentCalls, h.hlPositionCalls], [[], []], "no agent order and no venue read");
});

test("a sandbox Rescuer without simCut never cuts and never falls through to the agent", async () => {
  const h = sandboxRescue({ vault: 0n, withSimCut: false });
  await h.alarm();
  assert.deepEqual(types(h.events), ["reserve_empty"]);
  assert.deepEqual([h.agentCalls, h.hlPositionCalls, h.sb.size], [[], [], 1]);
});

test("DRY_RUN: no rescue sent, no cut, size unchanged", async () => {
  for (const vault of [0n, 200n * USDC]) {
    const h = sandboxRescue({ vault, dryRun: true });
    await h.sb.crash();
    await h.alarm();
    await h.alarm(SHRINK_GAP_MS);
    assert.ok(!types(h.events).includes("shrunk"), JSON.stringify(types(h.events)));
    assert.deepEqual([h.sends.length, h.sb.size, h.agentCalls], [0, 1, []]);
  }
});

test("a sandbox MockPrice older than maxPriceAgeSecs is skipped without a send", async () => {
  const h = sandboxRescue({ mockTime: 1_700_000_000n - 61n });
  await h.sb.crash();
  await h.alarm();
  const skipped = h.events.find((e) => e.type === "rescue_skipped");
  assert.ok(skipped, JSON.stringify(types(h.events)));
  assert.equal(skipped.stale, true);
  assert.deepEqual([h.sends.length, h.logs.length], [0, 0]);
});

test("F-29: once Circle's forward is COMPLETE the sandbox credits the simulated position (no ledger wait)", async () => {
  const done: ForwardStatus = { state: "COMPLETE", txHash: "0xFWD", feeExecuted: 300_000n };
  const h = sandboxRescue({ forward: [null, { state: "PENDING" }, done] });
  await h.sb.crash();
  await h.alarm();
  const credited = h.events.find((e) => e.type === "hl_credited")!;
  assert.equal(credited.simulated, true);
  assert.equal(credited.forwardTxHash, "0xFWD");
  assert.equal(credited.usdc, 49.7); // 50 sent, less Circle's 0.3 fee
  assert.equal(credited.liqPx, 0, "49.7 USDC on a 10 USDC margin takes a long's line to 0, never below");
  assert.equal(h.sb.liqPx, credited.liqPx);
  assert.deepEqual(
    types(h.events).filter((t) => MOVE_1.includes(String(t))),
    MOVE_1,
  );
  assert.equal(h.logs[0].credited, 49.7);
  assert.equal(h.logs[0].simulated, true, "the log says the credit time is not a measurement");
});

test("F-29: a FAILED forward is an error, with no simulated credit", async () => {
  const h = sandboxRescue({ forward: [{ state: "FAILED" }] });
  await h.sb.crash();
  await h.alarm();
  assert.equal(h.events.filter((e) => e.type === "hl_credited").length, 0);
  assert.match(String(h.events.find((e) => e.type === "error")!.error), /forward to HyperCore FAILED/);
  assert.equal(h.sb.liqPx, 60);
});

test("F-29: a simulated top-up moves liqPx by usdc / coin held, away from the price on either side", () => {
  const long = sandbox(LONG).sb; // 10 USDC margin between 75 and 60: 2/3 SOL
  assert.deepEqual(long.topUp(10), { liqPx: 45 });
  const short = sandbox(SHORT).sb;
  assert.deepEqual(short.topUp(10), { liqPx: 105 });
});

test("F-29: no forward within 120 s is the credit-timeout error the app reads as pending", async () => {
  const h = sandboxRescue({ forward: [{ state: "PENDING" }] });
  await h.sb.crash();
  await h.alarm();
  assert.equal(h.events.filter((e) => e.type === "hl_credited").length, 0);
  assert.match(String(h.events.find((e) => e.type === "error")!.error), /^no HyperCore credit within 120 s/);
});

test("repeated rescues can't walk the sandbox price toward zero: a drifted position is put back before the crash", async () => {
  // The bug this guards: each crash lands just inside the current line, and each simulated credit moves the line, so
  // five rescues took the live sandbox from 75 to 1.82.
  const { sb } = sandbox(LONG, true);
  const prices: number[] = [];
  for (let i = 0; i < 20; i++) {
    prices.push((await sb.crash()).price);
    sb.topUp(9.7);
  }
  const span = LONG.startPrice - LONG.liqPx;
  for (const p of prices) assert.ok(p > LONG.liqPx - span, `crash price ${p} stays near the configured line`);
  assert.ok(Math.abs(sb.liqPx - LONG.liqPx) <= span / 2 + (9.7 * span) / 10, "the line stays within its bound");

  // Small moves are kept: one credit with a realistic margin leaves the next crash relative to the moved line.
  const real = sandbox({ side: "long", startPrice: 192, liqPx: 175, marginUsdc: 100 }, true).sb;
  await real.crash();
  const { liqPx } = real.topUp(9.7);
  assert.ok(
    Math.abs(liqPx - (175 - 9.7 / (100 / 17))) < 1e-3,
    `a 9.7 USDC credit moves the line about $1.65, got ${liqPx}`,
  );
  assert.equal((await real.crash()).price, round4(liqPx * (1 + floorFor("SOL") / 2)));
});
