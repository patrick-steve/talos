// Lane mechanics of the Oct 10 replay on synthetic price paths: same capital, rescue timing and fees, shrink rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Side } from "../../sdk/src/alarm.js";
import { MAINT, type Klines } from "../../sim/klines.js";
import {
  CCTP_FAST_FEE,
  FORWARD_FEE_USDC,
  LANES,
  LAND_SECS,
  NOTIONAL,
  RESERVE_X,
  SHRINK_COOLDOWN_SECS,
  runLane,
  type Lane,
} from "../../sim/lanes.js";

const P0 = 100;
const MM = MAINT.SOL;
const path = (prices: number[]): Klines => ({ lo: [...prices], hi: [...prices], cl: [...prices] });
const flat = (n: number, p: number) => Array<number>(n).fill(p);
const ramp = (n: number, p0: number, pctPerSec: number) =>
  Array.from({ length: n }, (_, i) => p0 * (1 + pctPerSec * i));
const run = (lane: Lane, d: Klines, side: Side = "long", lev = 20) => runLane(lane, d, 0, side, lev, "SOL", true);
const kinds = (lane: Lane, d: Klines, side: Side = "long", lev = 20) =>
  run(lane, d, side, lev).events.map((e) => e.kind);

// The long liquidates once a second's price is below (q P0 - m) / (q (1 - mm)), q = NOTIONAL / P0.
const liqEdge = (m: number) => {
  const q = NOTIONAL / P0;
  return (q * P0 - m) / (q * (1 - MM));
};
// Flat at P0 long enough to settle, then one jump to `px` held to the end.
const jumpTo = (px: number, at = 300, n = 600) => path([...flat(at, P0), ...flat(n - at, px)]);

const m0 = NOTIONAL / 20;
const fall = path(ramp(3600, P0, -1e-4)); // -0.01%/s for an hour: -36%
const rise = path(ramp(3600, P0, 1e-4));

test("a steady fall liquidates the bare long but not the one with 3x parked margin", () => {
  const fall12 = path(ramp(1200, P0, -1e-4)); // -12%: past the bare edge (~-4%), short of the parked one (~-13%)
  const none = run("none", fall12);
  const parked = run("static", fall12);
  assert.equal(none.liquidated, true);
  assert.notEqual(none.liqT, null);
  assert.equal(parked.liquidated, false);
  for (const lane of ["none", "static"] as Lane[])
    assert.ok(
      kinds(lane, fall).every((k) => k === "liquidated"),
      `${lane} never rescues or shrinks`,
    );
});

test("liqT is set only when the lane is liquidated", () => {
  for (const lane of LANES) {
    const r = run(lane, path(flat(600, P0)));
    assert.equal(r.liquidated, false);
    assert.equal(r.liqT, null);
    assert.equal(r.finalExposure, 1);
  }
});

test("same capital: none, rescueOnly and talos hold m0 on the venue before the alarm, static holds 3 m0", () => {
  for (const [lane, m] of [
    ["none", m0],
    ["rescueOnly", m0],
    ["talos", m0],
    ["static", (1 + RESERVE_X) * m0],
  ] as const) {
    const edge = liqEdge(m);
    assert.equal(run(lane, jumpTo(edge * (1 + 1e-6))).liquidated, false, `${lane} just above the edge`);
    assert.equal(run(lane, jumpTo(edge * (1 - 1e-6))).liquidated, true, `${lane} just below the edge`);
  }
});

// Fall until the alarm fires, then hold that price; the rescue lands while flat.
const alarmThenFlat = (): { d: Klines; sent: number } => {
  const sent = run("rescueOnly", fall).events.find((e) => e.kind === "alarm_rescue_sent")!.t;
  return { d: path([...fall.cl.slice(0, sent + 1), ...flat(600, fall.cl[sent])]), sent };
};

test("the rescue is sent once at the alarm and lands LAND_SECS later", () => {
  const { d, sent } = alarmThenFlat();
  const r = run("rescueOnly", d);
  const s = r.events.filter((e) => e.kind === "alarm_rescue_sent");
  const l = r.events.filter((e) => e.kind === "rescue_landed");
  assert.equal(r.rescues, 1);
  assert.deepEqual([s.length, l.length, s[0].t], [1, 1, sent]);
  assert.equal(l[0].t - s[0].t, LAND_SECS);
  assert.equal(LAND_SECS, 12);
  assert.equal(r.liquidated, false);
});

test("the landed margin is the reserve net of the fast fee and forwarder fee", () => {
  const { d, sent } = alarmThenFlat();
  const edge = liqEdge(m0 + RESERVE_X * m0 * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC);
  const after = sent + LAND_SECS + 1;
  for (const [k, liq] of [
    [1 + 1e-6, false],
    [1 - 1e-6, true],
  ] as const) {
    const jumped = path([...d.cl.slice(0, after), ...flat(300, edge * k)]);
    for (const lane of ["rescueOnly", "talos"] as Lane[]) {
      const r = run(lane, jumped);
      assert.equal(r.liquidated, liq, `${lane}: jump to edge x ${k}`);
      if (liq) assert.equal(r.liqT, after);
    }
  }
});

// +-1% every second: volatility so high the alarm stays on, even while the rescue is in flight.
const whipsaw = path(Array.from({ length: 400 }, (_, i) => P0 * (1 + (i % 2 ? -0.01 : 0.01))));

test("talos shrinks only after the rescue has landed, at most once per cooldown, 25% each", () => {
  const r = run("talos", whipsaw);
  const landedAt = r.events.findIndex((e) => e.kind === "rescue_landed");
  const shrinks = r.events.filter((e) => e.kind === "shrink_25").map((e) => e.t);
  assert.equal(r.rescues, 1);
  assert.equal(r.liquidated, false);
  assert.ok(shrinks.length >= 3, "the alarm stays on, so it shrinks repeatedly");
  assert.equal(r.shrinks, shrinks.length);
  // The alarm fires during the flight, but the first shrink waits for the landing (same second at the earliest).
  assert.ok(landedAt >= 0 && r.events.findIndex((e) => e.kind === "shrink_25") > landedAt);
  assert.ok(shrinks[0] >= r.events[landedAt].t);
  // The cooldown is what spaces them: exactly 60 s apart.
  for (let i = 1; i < shrinks.length; i++) assert.equal(shrinks[i] - shrinks[i - 1], SHRINK_COOLDOWN_SECS);
  assert.ok(Math.abs(r.finalExposure - 0.75 ** r.shrinks) < 1e-12);

  const rescueOnly = run("rescueOnly", whipsaw);
  assert.equal(rescueOnly.shrinks, 0);
  assert.ok(!rescueOnly.events.some((e) => e.kind === "shrink_25"));
});

// Only approximately symmetric: +0.01%/s up is not the price mirror of -0.01%/s down, so times may differ slightly.
test("a short on a steady rise mirrors the long on a steady fall", () => {
  for (const lane of LANES) {
    const long = run(lane, fall);
    const short = run(lane, rise, "short");
    assert.equal(short.liquidated, long.liquidated, lane);
    // Same kinds in the same first-occurrence order; the shrink count may differ with the asymmetry.
    const order = (r: typeof long) => [...new Set(r.events.map((e) => e.kind))];
    assert.deepEqual(order(short), order(long), lane);
    for (const kind of ["alarm_rescue_sent", "rescue_landed"] as const) {
      const at = (r: typeof long) => r.events.find((e) => e.kind === kind)?.t;
      assert.ok(Math.abs((at(short) ?? 0) - (at(long) ?? 0)) <= 60, `${lane} ${kind}`);
    }
  }
});

test("no alarm on a flat path, a short path ends cleanly, and the input is never written", () => {
  const short = path(flat(120, P0));
  for (const lane of LANES) assert.deepEqual(run(lane, short).events, [], lane);
  const copy = structuredClone(fall);
  for (const lane of LANES) for (const side of ["long", "short"] as Side[]) run(lane, fall, side);
  assert.deepEqual(fall, copy);
});
