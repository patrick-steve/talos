// The address check's replay on synthetic 1 s paths: each outcome, the basis and gap guards, the implied margin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SHRINK_FRACTION, type Path } from "../../sdk/src/lanes.js";
import {
  HORIZON_SECS,
  impliedMargin,
  pathWindow,
  replayLiquidation,
  summarize,
  type Checked,
  type Liquidation,
  type Replay,
} from "../../sdk/src/replay.js";

const MM = 0.0125;
const PLIQ = 100;
const T = 1_790_000_000_000; // ms; the liquidation, on a whole second
const liq = (o: Partial<Liquidation> = {}): Liquidation => ({
  coin: "TEST", // an uncalibrated coin: the default 2% alarm floor
  side: "long",
  q: 10,
  time: T,
  markPx: PLIQ,
  openedAt: null,
  ...o,
});
const { from, to } = pathWindow(liq());
const AT = T / 1000 - from; // the liquidation's index in the path
const N = to - from;

/** A path from a close per second (index relative to the liquidation); `low` overrides the adverse extreme. */
function path(close: (dt: number) => number, low: (dt: number) => number = close): Path {
  const cl = Array.from({ length: N }, (_, i) => close(i - AT));
  const lo = Array.from({ length: N }, (_, i) => Math.min(cl[i], low(i - AT)));
  return { lo, hi: [...cl], cl };
}
/** Linear from `a` at dt0 to `b` at dt1, flat outside. */
const ramp = (dt0: number, a: number, dt1: number, b: number) => (dt: number) =>
  dt <= dt0 ? a : dt >= dt1 ? b : a + ((b - a) * (dt - dt0)) / (dt1 - dt0);
const run = (p: Path, l = liq()) => replayLiquidation(l, p, MM);
const checked = (r: Replay): Checked => {
  assert.notEqual(r.outcome, "unknown", "replayed");
  return r as Checked;
};

// Three seconds from 103 to the line, then under it.
const drop = path(ramp(-3, 103, 0, 100), (dt) => (dt >= 0 ? 99.5 : Infinity));
// 103 an hour before, a 100 s fall to the line, a wick to 99.5, back to 103.
const wick = path(
  (dt) => (dt < 0 ? ramp(-100, 103, 0, 100)(dt) : ramp(0, 100, 120, 103)(dt)),
  (dt) => (dt === 0 ? 99.5 : Infinity),
);

test("implied margin: equity equals maintenance at the liquidation, for either side", () => {
  assert.equal(impliedMargin(10, 100, MM, 103), 42.5); // 12.5 maintenance + 30 of price
  assert.equal(impliedMargin(-10, 100, MM, 97), 42.5);
  assert.equal(impliedMargin(10, 100, MM, 100), 12.5);
  const r = checked(run(wick));
  assert.equal(r.margin, 42.5);
  assert.equal(r.leverage, 1030 / 42.5);
});

test("a wick the backup absorbs is saved by the backup at full size", () => {
  const r = checked(run(wick));
  assert.equal(r.outcome, "saved");
  assert.equal(r.backupLiq, null);
  assert.equal(r.kept, 1);
  assert.deepEqual(r.cuts, []);
  assert.ok(r.alarm !== null && r.landed === r.alarm + 12, "lands 12 s after the alarm");
  assert.ok(r.landed! < T / 1000, "before the real liquidation");
  assert.ok(r.liqAfter < 99.5, "the backup moved the line past the wick");
});

test("a short mirrors the long", () => {
  const m = (p: Path): Path => ({
    lo: p.hi.map((x) => 1e4 / x),
    hi: p.lo.map((x) => 1e4 / x),
    cl: p.cl.map((x) => 1e4 / x),
  });
  const r = checked(run(m(wick), liq({ side: "short", q: -10 })));
  const long = checked(run(wick));
  assert.equal(r.outcome, "saved");
  assert.ok(Math.abs(r.alarm! - long.alarm!) <= 3, `alarm ${r.alarm! - long.alarm!} s apart`);
  assert.ok(r.liqAfter > 100.5);
});

test("a long slide needs the cuts: backup only is liquidated, the cuts keep 0.75^k of the size", () => {
  const r = checked(run(path(ramp(-300, 103, 900, 88))));
  assert.equal(r.outcome, "cut");
  assert.ok(r.backupLiq !== null && r.backupLiq > r.landed!, "backup landed, then the slide took it");
  assert.equal(r.cutsLiq, null);
  assert.ok(r.cuts.length > 0);
  assert.ok(Math.abs(r.kept - (1 - SHRINK_FRACTION) ** r.cuts.length) < 1e-12);
  for (let i = 1; i < r.cuts.length; i++) assert.ok(r.cuts[i] - r.cuts[i - 1] >= 60, "at most one cut a minute");
});

test("a cut when backup only also survives is still saved by the backup, with the cut on the card", () => {
  // Down to 92.5 after the backup lands: inside the 2% alarm of the new line (~91.4), never through it.
  const r = checked(run(path((dt) => (dt < 0 ? ramp(-100, 103, 0, 100)(dt) : ramp(0, 100, 300, 92.5)(dt)))));
  assert.equal(r.outcome, "saved");
  assert.ok(r.cuts.length > 0 && r.kept < 1, "the cuts lane cut anyway");
});

test("a drop inside 12 s is too fast: liquidated before the backup lands", () => {
  const r = checked(run(drop));
  assert.equal(r.outcome, "tooFast");
  assert.equal(r.fast, "beforeLanding");
  assert.notEqual(r.alarm, null);
  assert.equal(r.landed, null);
  assert.equal(r.backupLiq, r.cutsLiq);
});

test("a crash after the backup lands outruns one cut a minute: too fast, the second wording", () => {
  const r = checked(run(path((dt) => (dt < 30 ? ramp(-300, 103, 0, 100)(dt) : ramp(30, 100, 40, 80)(dt)))));
  assert.equal(r.outcome, "tooFast");
  assert.equal(r.fast, "outrun");
  assert.ok(r.landed !== null && r.backupLiq! > r.landed && r.cutsLiq! > r.landed);
});

test("missing or broken price data, and a spot price far from the mark, are couldn't check", () => {
  assert.deepEqual(run(null as unknown as Path), { liq: liq(), outcome: "unknown", why: "gap" });
  const nan = path(ramp(-100, 103, 0, 100));
  nan.cl[AT - 500] = NaN;
  assert.equal((run(nan) as { why: string }).why, "gap");
  const short = path(() => 100);
  for (const a of [short.lo, short.hi, short.cl]) a.length = AT; // data ends before the liquidation
  assert.equal((run(short) as { why: string }).why, "gap");
  const early = path(
    (dt) => (dt < 0 ? ramp(-100, 103, 0, 100)(dt) : 103),
    (dt) => (dt === 0 ? 99.5 : Infinity),
  );
  for (const a of [early.lo, early.hi, early.cl]) a.length = AT + 100; // survives, but only 100 s of the hour after
  assert.equal(checked(run(wick)).outcome, "saved", "the same wick with the full hour is saved");
  assert.equal((run(early) as { why: string }).why, "gap", "not saved on a path short of the horizon");
  const basis = path(ramp(-100, 106, 0, 103)); // 3% from the mark at the liquidation second
  assert.equal((run(basis) as { why: string }).why, "basis");
  assert.equal(checked(run(path(ramp(-100, 104, 0, 101.5)))).outcome, "saved", "1.5% is scaled away");
  assert.equal((replayLiquidation(liq(), wick, NaN) as { why: string }).why, "noPair");
});

test("the replay starts at the position's last open, or after an earlier crossing of the line", () => {
  const opened = checked(run(wick, liq({ openedAt: T - 50_000 }))); // 50 s before: price was 101.5
  assert.equal(opened.margin, impliedMargin(10, PLIQ, MM, 101.5));
  // Under the line 20 min before: the account must have had more margin then, so the replay starts after it.
  const drift = (dt: number) => (dt < -100 ? ramp(-3600, 110, -100, 103)(dt) : ramp(-100, 103, 0, 100)(dt));
  const crossed = checked(run(path((dt) => (dt === -1200 ? 99 : drift(dt)))));
  assert.equal(crossed.margin, impliedMargin(10, PLIQ, MM, drift(-1199)));
});

test("chart points keep the wick and stay inside the horizon", () => {
  const r = checked(run(wick));
  assert.ok(
    r.points.some((p) => p.price === 99.5),
    "the liquidating wick is kept",
  );
  assert.ok(r.points.length <= 151);
  assert.ok(r.points.every((p) => p.t >= from && p.t < T / 1000 + HORIZON_SECS));
});

test("summarize counts each outcome and averages the size kept by the cuts", () => {
  const rs = [run(wick), run(path(ramp(-300, 103, 900, 88))), run(drop), run(null as never)];
  const s = summarize(rs);
  const cut = checked(rs[1]);
  assert.deepEqual(s, { found: 4, checked: 3, saved: 1, cut: 1, tooFast: 1, unknown: 1, avgKept: cut.kept });
  assert.equal(summarize([]).avgKept, null);
});
