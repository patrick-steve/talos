// Keeper judge sandbox over fakes: crash/reset prices and the alarm they cause, the /crash /reset /price routes, dry
// run sends nothing, the devnet-only config gate and genesis check, MockPrice decoding and the sandbox rescue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { decide, floorFor } from "../../sdk/src/alarm.js";
import { DISC, SIDE_LONG, USDC_MINT_MAINNET, reservePda, type ReserveAccount } from "../../sdk/src/program.js";
import { loadConfig, type SandboxConfig, type WatchConfig } from "../../keeper/src/config.js";
import { startEvents, type EmitInput } from "../../keeper/src/events.js";
import { Rescuer, SANDBOX_NOTE, type RescueLogLine } from "../../keeper/src/rescue.js";
import { DEVNET_GENESIS, Sandbox, assertDevnet, mockPriceSource, sandboxRoutes } from "../../keeper/src/sandbox.js";
import { Watcher } from "../../keeper/src/watch.js";

const OWNER = "11111111111111111111111111111112";
const HL_USER = "0x5632c831ae74093163f171e122199a244749e78e";
const RESERVE = reservePda(new PublicKey(OWNER), HL_USER);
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
  await assert.rejects(sandboxRoutes([])["/crash"]({}), /no sandbox position/);
});

test("dry run sends no transaction; live sends one set-price per press with the price in 1e8", async () => {
  const dry = sandbox(LONG, true);
  await dry.sb.setPrice(70);
  await dry.sb.crash();
  await dry.sb.reset();
  assert.equal(dry.sent.length, 0);
  assert.deepEqual(
    dry.events.map((e) => [e.type, e.price]),
    [
      ["sandbox_price", 70],
      ["sandbox_price", 60.42],
      ["sandbox_price", 75],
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
  assert.deepEqual(cfg.positions[0].sandbox, LONG);
  assert.deepEqual(loadConfig(write(sb({ size: 2 }))).positions[0].sandbox, { ...LONG, size: 2 });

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
  ];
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

/** A sandbox Rescuer over fakes, with an agent it must never call; the vault and MockPrice time are set per case. */
async function sandboxRescue(o: { vault?: bigint; mockTime?: bigint } = {}) {
  let now = 1_700_000_000_000;
  let sentAt = 0;
  const events: EmitInput[] = [];
  const logs: RescueLogLine[] = [];
  const agentCalls: string[] = [];
  const sends: unknown[] = [];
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
      maxPerHour: 100n * USDC,
      cooldownSecs: 30,
      maxFeeCap: USDC,
      shrinkOptIn: true,
    },
  } as unknown as ReserveAccount; // only the fields the executor reads
  const rescuer = new Rescuer(cfgOf(LONG), {
    chain: {
      readReserve: async () => reserve,
      vaultBalance: async () => o.vault ?? 200n * USDC,
      sendRescue: async (a) => (sends.push(a), (sentAt = now += 400), { sig: "SIG", pythTxs: [] }),
    },
    price: mockPriceSource(async () => mockAccount({ time: o.mockTime }), RESERVE),
    quoteFee: async () => ({ bps: 1, forwardFeeHigh: 0n, maxFee: 5_000n }),
    hl: {
      position: async () => ({ pos: null, withdrawable: 0 }),
      ledger: async () => (sentAt && now >= sentAt + 3000 ? [{ time: sentAt + 3000, type: "send", usdc: 49.995 }] : []),
    },
    agent: {
      addIsolatedMargin: async () => (agentCalls.push("add"), null),
      shrink: async () => (agentCalls.push("shrink"), null),
    },
    emit: (e) => events.push(e),
    appendLog: (l) => logs.push(l),
    now: () => now,
    sleep: async (ms) => void (now += ms),
    dryRun: false,
    sandbox: true,
  });
  const { sb } = sandbox();
  await sb.crash();
  const { pos, mark } = await sb.read();
  await rescuer.onAlarm({
    reserve: RESERVE.toBase58(),
    pos: { ...pos!, isolated: true }, // even an isolated-looking position gets no top-up: it is simulated
    mark,
    decision: decide({ side: "long", mark, liqPx: 60, sigma: 0, coin: "SOL" }),
    t: now,
  });
  return { events, logs, agentCalls, sends };
}

test("a sandbox rescue tags rescue_sent, margin_added and its log line as sandbox, and never calls an agent", async () => {
  const { events, logs, agentCalls } = await sandboxRescue();
  const sent = events.find((e) => e.type === "rescue_sent");
  const added = events.find((e) => e.type === "margin_added");
  assert.ok(sent && added, JSON.stringify(events.map((e) => e.type)));
  assert.equal(sent.sandbox, true);
  assert.deepEqual([added.sandbox, added.usdc, added.note, added.margin], [true, 49.995, SANDBOX_NOTE, undefined]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].sandbox, true);
  assert.deepEqual(agentCalls, []);
});

test("a sandbox reserve that is empty never shrinks, even with shrinkOptIn and an agent", async () => {
  const { events, agentCalls, sends } = await sandboxRescue({ vault: 0n });
  assert.deepEqual(
    events.map((e) => e.type),
    ["reserve_empty"],
  );
  assert.deepEqual([agentCalls, sends.length], [[], 0]);
});

test("a sandbox MockPrice older than maxPriceAgeSecs is skipped without a send", async () => {
  const { events, logs, sends } = await sandboxRescue({ mockTime: 1_700_000_000n - 61n });
  const skipped = events.find((e) => e.type === "rescue_skipped");
  assert.ok(skipped, JSON.stringify(events.map((e) => e.type)));
  assert.equal(skipped.stale, true);
  assert.deepEqual([sends.length, logs.length], [0, 0]);
});
