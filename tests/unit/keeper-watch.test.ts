// Keeper watch loop with an injected fake reader: distance, edge-triggered alarms, the onAlarm hook,
// warm-up, guards; and config validation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, distanceToLiq, floorFor, type Side } from "../../sdk/src/alarm.js";
import { loadConfig, type WatchConfig } from "../../keeper/src/config.js";
import type { EmitInput } from "../../keeper/src/events.js";
import type { Position, Snapshot } from "../../keeper/src/hl.js";
import { Watcher, type AlarmContext } from "../../keeper/src/watch.js";

const OWNER = "11111111111111111111111111111112";
const HL_USER = "0x5632c831ae74093163f171e122199a244749e78e";
const CFG: WatchConfig = { owner: OWNER, hlUser: HL_USER, coin: "SOL" };

const position = (side: Side, liqPx: number | null): Position => ({
  coin: "SOL",
  side,
  size: 1,
  entryPx: 100,
  liqPx,
  isolated: true,
  leverage: 5,
  marginUsed: 20,
  positionValue: 100,
});

/** A watcher over a snapshot the test edits, its events, and a clock stepped `stepMs` (1 s) per tick. */
function rig(opts: {
  dryRun: boolean;
  stepMs?: number;
  onAlarm?: (c: AlarmContext) => Promise<void>;
  read?: () => Promise<Snapshot>;
}) {
  const snap: Snapshot = { pos: position("long", 60), withdrawable: 0, mark: 75 };
  const events: EmitInput[] = [];
  let now = 1_700_000_000_000;
  const w = new Watcher(CFG, {
    dryRun: opts.dryRun,
    onAlarm: opts.onAlarm,
    emit: (e) => events.push(e),
    read: opts.read ?? (async () => ({ ...snap })),
  });
  const tick = () => w.tick((now += opts.stepMs ?? 1000));
  const types = () => events.map((e) => e.type).filter((t) => t !== "watching");
  return { w, snap, events, tick, types, of: (t: string) => events.filter((e) => e.type === t) };
}

/** Let a pending tick reach onAlarm. */
const flush = () => new Promise((r) => setImmediate(r));

/** Mark at `k` times the SOL floor away from liquidation, on the safe side. */
const markAt = (side: Side, liqPx: number, k: number) => {
  const d = floorFor("SOL") * k;
  return side === "long" ? liqPx / (1 - d) : liqPx / (1 + d);
};

test("tick distance matches distanceToLiq for a long and a short", async () => {
  for (const [side, liqPx] of [
    ["long", 60],
    ["short", 90],
  ] as const) {
    const r = rig({ dryRun: true });
    r.snap.pos = position(side, liqPx);
    await r.tick();
    const [t] = r.of("tick");
    assert.equal(t.distance, distanceToLiq(side, 75, liqPx));
    assert.equal(t.alarmPrice, decide({ side, mark: 75, liqPx, sigma: 0, coin: "SOL" }).alarmPrice);
    assert.equal(t.reserve, r.w.reserve);
  }
});

test("alarm is edge-triggered: once per crossing, alarm_cleared on recovery", async () => {
  // A frozen clock keeps sigma at 0 (same-second marks are skipped), so only the floor decides.
  const r = rig({ dryRun: true, stepMs: 0 });
  const walk = [3, 0.5, 0.5, 0.5, 3, 0.5];
  for (const k of walk) {
    r.snap.mark = markAt("long", 60, k);
    await r.tick();
  }
  assert.deepEqual(
    r.types().filter((t) => t !== "tick"),
    ["alarm", "alarm_cleared", "alarm"],
  );
  assert.equal(r.of("tick").length, walk.length);
});

test("onAlarm is not re-entered while pending, called again once it resolves; never in dry run", async () => {
  let release = () => {};
  const calls: AlarmContext[] = [];
  const r = rig({
    dryRun: false,
    onAlarm: (c) => {
      calls.push(c);
      return new Promise((res) => (release = res));
    },
  });
  r.snap.mark = markAt("long", 60, 3);
  for (let i = 0; i < 61; i++) await r.tick(); // warm up
  assert.equal(calls.length, 0);

  r.snap.mark = markAt("long", 60, 0.5);
  const first = r.tick();
  await flush();
  await r.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reserve, r.w.reserve);
  assert.equal(calls[0].decision.rescue, true);
  release();
  await first;
  const third = r.tick();
  await flush();
  assert.equal(calls.length, 2);
  release();
  await third;

  let dryCalls = 0;
  const dry = rig({ dryRun: true, onAlarm: async () => void dryCalls++ });
  dry.snap.mark = markAt("long", 60, 0.5);
  for (let i = 0; i < 3; i++) await dry.tick();
  assert.equal(dry.of("alarm").length, 1);
  assert.equal(dryCalls, 0);
});

test("live mode waits for 60 returns before ticking; dry run ticks at once", async () => {
  const live = rig({ dryRun: false });
  for (let i = 1; i <= 60; i++) {
    live.snap.mark = 75 + (i % 2) * 0.01;
    await live.tick();
  }
  assert.equal(live.of("tick").length, 0); // the first mark is not a return: 59 samples so far
  await live.tick();
  assert.equal(live.of("tick").length, 1);
  assert.equal(live.of("tick")[0].warm, true);

  const dry = rig({ dryRun: true });
  await dry.tick();
  assert.equal(dry.of("tick").length, 1);
});

test("guards: no liquidation price, closed position, reader errors, bad marks", async () => {
  const noLiq = rig({ dryRun: true });
  noLiq.snap.pos = position("long", null);
  await noLiq.tick();
  assert.deepEqual(noLiq.types(), []);

  const lost = rig({ dryRun: true });
  lost.snap.pos = position("long", 60);
  lost.snap.mark = markAt("long", 60, 0.5);
  await lost.tick();
  lost.snap.pos = position("long", null);
  await lost.tick();
  lost.snap.pos = position("long", 60);
  await lost.tick();
  assert.deepEqual(lost.types(), ["tick", "alarm", "alarm_cleared", "tick", "alarm"]);

  let releaseRead = () => {};
  let reads = 0;
  const slow = rig({
    dryRun: true,
    read: () => {
      reads++;
      return new Promise((res) => (releaseRead = () => res({ pos: position("long", 60), withdrawable: 0, mark: 75 })));
    },
  });
  const pending = slow.tick();
  await slow.tick(); // previous read still in flight: skipped
  releaseRead();
  await pending;
  assert.equal(reads, 1);
  assert.equal(slow.of("tick").length, 1);

  const closed = rig({ dryRun: true });
  await closed.tick();
  closed.snap.pos = null;
  await closed.tick();
  await closed.tick();
  assert.equal(closed.of("position_closed").length, 1);

  let fail = true;
  const flaky = rig({
    dryRun: true,
    read: async () => {
      if (fail) {
        fail = false;
        throw new Error("rate limited");
      }
      return { pos: position("long", 60), withdrawable: 0, mark: 75 };
    },
  });
  await flaky.tick();
  await flaky.tick();
  assert.deepEqual(flaky.types(), ["error", "tick"]);
  assert.equal(flaky.of("error")[0].error, "rate limited");

  const zero = rig({ dryRun: true });
  zero.snap.mark = 0;
  await assert.doesNotReject(zero.tick());
  assert.match(String(zero.of("error")[0]?.error), /mark/);
});

test("loadConfig accepts the example with real values and names each bad field", () => {
  const dir = mkdtempSync(join(tmpdir(), "talos-config-"));
  const example = JSON.parse(readFileSync(new URL("../../keeper/config.example.json", import.meta.url), "utf8"));
  const write = (c: unknown) => {
    const p = join(dir, `${Math.random()}.json`);
    writeFileSync(p, JSON.stringify(c));
    return p;
  };
  const good = { ...example, positions: [{ ...example.positions[0], owner: OWNER, hlUser: HL_USER }] };
  delete good.tickMs;
  delete good.eventsPort;
  delete good.testnetHl;
  const cfg = loadConfig(write(good));
  assert.deepEqual([cfg.tickMs, cfg.eventsPort, cfg.testnetHl], [1000, 8787, false]);
  assert.deepEqual(cfg.positions[0], { owner: OWNER, hlUser: HL_USER, coin: "SOL", agentKeyEnv: "HL_AGENT_KEY_1" });
  assert.equal(cfg.rpc, example.rpc);
  assert.equal(cfg.rescueLog, "docs/rescue-log.jsonl");
  assert.equal(loadConfig(write({ ...good, rescueLog: "x.jsonl" })).rescueLog, "x.jsonl");
  // Empty is fine: a sign-up keeper finds its reserves on chain (main.ts still refuses empty without sign-up).
  assert.deepEqual(loadConfig(write({ ...good, positions: [] })).positions, []);

  const pos = (o: object) => ({ ...good, positions: [{ ...good.positions[0], ...o }] });
  const bad: [unknown, RegExp][] = [
    [{ ...good, positions: {} }, /config: positions /],
    [pos({ owner: "not-a-key" }), /config: positions\[0\]\.owner /],
    [pos({ owner: 5 }), /config: positions\[0\]\.owner /],
    [pos({ hlUser: "0x1234" }), /config: positions\[0\]\.hlUser /],
    [pos({ coin: "" }), /config: positions\[0\]\.coin /],
    [pos({ coin: "DOGE" }), /config: positions\[0\]\.coin must be one of SOL, BTC, ETH/],
    [pos({ coin: "constructor" }), /config: positions\[0\]\.coin /],
    [{ ...good, tickMs: 0 }, /config: tickMs /],
    [{ ...good, eventsPort: 1.5 }, /config: eventsPort /],
    [{ ...good, rescueLog: 5 }, /config: rescueLog /],
  ];
  for (const [c, msg] of bad) assert.throws(() => loadConfig(write(c)), msg);
});
