// The chart layer's pure geometry: scales, paths, the clock, lanes and the aria label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bandPath,
  between,
  chartLabel,
  chartLanes,
  clock,
  dayLabel,
  extent,
  fitY,
  from,
  kneeScale,
  linePath,
  priceAt,
  priceTicks,
  reveal,
  scale,
  stepPath,
  timeTicks,
  type Lane,
} from "../../app/src/chart.js";

const T0 = 1760130000; // 2025-10-10 21:00:00 UTC
const LANDED = T0 + 761; // 21:12:41, the backup landed and the liq line slid
const id = (v: number) => v;

test("scale is linear and clamped, and a zero span maps to the middle", () => {
  const s = scale([0, 10], [0, 100]);
  assert.equal(s(5), 50);
  assert.equal(s(-4), 0);
  assert.equal(s(40), 100);
  assert.equal(scale([0, 10], [100, 0])(2), 80); // an inverted range, as the y axis uses
  assert.equal(scale([3, 3], [0, 100])(3), 50);
  assert.ok(!Number.isNaN(scale([3, 3], [0, 100])(7)));
});

test("extent spans time and pads price", () => {
  const e = extent(
    [
      { t: 5, price: 10 },
      { t: 1, price: 30 },
      { t: 9, price: 20 },
    ],
    2,
  );
  assert.deepEqual(e, { t: [1, 9], price: [8, 32] });
});

test("linePath draws M then L, rounded to 0.1", () => {
  const pts = [
    { t: 0, price: 0 },
    { t: 1.234, price: 5.66 },
    { t: 2, price: 3 },
  ];
  assert.equal(linePath(pts, id, id), "M0 0L1.2 5.7L2 3");
});

test("stepPath holds $181 until 21:12:41, steps once to $141 and runs to the end", () => {
  const x = scale([T0, T0 + 1200], [0, 1200]);
  const y = scale([140, 200], [300, 0]);
  const d = stepPath(
    [
      { t: T0, price: 181 },
      { t: LANDED, price: 141 },
    ],
    x,
    y,
    T0 + 1200,
  );
  const pts = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const verticals = pts.slice(1).filter(([px, py], i) => px === pts[i][0] && py !== pts[i][1]);
  assert.equal(verticals.length, 1);
  assert.equal(verticals[0][0], x(LANDED));
  assert.equal(pts[pts.length - 1][0], 1200);
  assert.equal(pts[pts.length - 1][1], y(141));
});

test("priceAt interpolates and holds flat outside; between cuts the backup segment", () => {
  const pts = [
    { t: 0, price: 100 },
    { t: 10, price: 200 },
    { t: 20, price: 100 },
  ];
  assert.equal(priceAt(pts, 5), 150);
  assert.equal(priceAt(pts, -3), 100);
  assert.equal(priceAt(pts, 99), 100);
  assert.deepEqual(between(pts, 5, 15), [
    { t: 5, price: 150 },
    { t: 10, price: 200 },
    { t: 15, price: 150 },
  ]);
});

test("clock is a 24h mono time in UTC, or in a named zone", () => {
  assert.equal(clock(LANDED), "21:12:41");
  assert.equal(clock(LANDED, "Asia/Singapore"), "05:12:41");
  assert.equal(clock(T0 + 3 * 3600), "00:00:00"); // h23: midnight is 00, never 24
});

const lane = (id: Lane["id"]): Lane => ({ id, label: id, points: [] });

test("chartLanes keeps three lanes and refuses an id twice", () => {
  const kept = chartLanes([lane("none"), lane("parked"), lane("talos"), lane("none")]);
  assert.deepEqual(
    kept.map((l) => l.dash),
    ["var(--dash-lane-none)", "var(--dash-lane-parked)", "var(--dash-lane-talos)"],
  );
  assert.throws(() => chartLanes([lane("talos"), lane("talos")]), /duplicate/);
});

test("the lane dashes in tokens.css are pairwise distinct, so lanes never rely on colour", () => {
  const css = readFileSync(new URL("../../app/src/tokens.css", import.meta.url), "utf8");
  const dashes = [...css.matchAll(/--dash-lane-(\w+):\s*([^;]+);/g)].map((m) => m[2].trim());
  assert.equal(dashes.length, 3);
  assert.equal(new Set(dashes).size, 3);
});

test("chartLabel names the price move, the liq slide, the alarm and the outcome", () => {
  const points = [
    { t: T0, price: 196.55 },
    { t: T0 + 1200, price: 194.2 },
  ];
  const marks = {
    liq: [
      { t: T0, price: 181 },
      { t: LANDED, price: 141 },
    ],
    alarm: T0 + 749,
    end: { t: T0 + 1200, kind: "open" as const, note: "full size" },
  };
  assert.equal(
    chartLabel(points, marks),
    "Price $196.55 to $194.20, 21:00 to 21:20 UTC; liquidation line $181 to $141; alarm 21:12:29; still open, full size",
  );
  const lanes: Lane[] = [{ ...lane("none"), label: "No backup", end: { t: T0 + 861, kind: "liquidated" } }];
  assert.match(chartLabel(points, { liq: [] }, lanes), /No backup: liquidated 21:14:21$/);
});

test("reveal keeps only what is drawn by `now`, and the latest end is the one with the largest t", () => {
  const points = [
    { t: T0, price: 196 },
    { t: T0 + 1000, price: 176 },
  ];
  const marks = { liq: [{ t: T0, price: 181 }], alarm: T0 + 749, end: { t: T0 + 1000, kind: "open" as const } };
  // Out of time order on purpose: the live region must still speak the later end.
  const lanes: Lane[] = [
    { ...lane("parked"), end: { t: T0 + 900, kind: "liquidated" } },
    { ...lane("none"), end: { t: T0 + 600, kind: "liquidated" } },
  ];
  const early = reveal(T0 + 500, points, marks, lanes);
  assert.deepEqual(early.points.at(-1), { t: T0 + 500, price: 186 });
  assert.equal(early.marks.alarm, undefined);
  assert.equal(early.marks.end, undefined);
  assert.equal(early.latest, undefined);
  assert.doesNotMatch(chartLabel(early.points, early.marks, early.lanes), /alarm|liquidated|open/);
  assert.equal(reveal(T0 + 950, points, marks, lanes).latest?.t, T0 + 900);
  const done = reveal(T0 + 1000, points, marks, lanes);
  assert.equal(done.latest?.kind, "open");
  assert.equal(chartLabel(done.points, done.marks, done.lanes), chartLabel(points, marks, lanes));
});

test("kneeScale: linear without a usable knee, continuous at the knee, the knee at its fraction", () => {
  const lin = scale([0, 100], [0, 1000]);
  for (const knee of [undefined, [0, 0.5], [100, 0.5], [150, 0.5], [50, 1], [50, 0]] as const) {
    const k = kneeScale([0, 100], [0, 1000], knee as [number, number] | undefined);
    for (const v of [0, 25, 50, 75, 100]) assert.equal(k(v), lin(v), `knee ${knee}: ${v}`);
  }
  const k = kneeScale([0, 100], [0, 1000], [20, 0.5]);
  assert.equal(k(0), 0);
  assert.equal(k(20), 500);
  assert.equal(k(100), 1000);
  assert.ok(Math.abs(k(20 - 1e-9) - k(20 + 1e-9)) < 1e-6, "no jump at the knee");
});

test("bandPath: closes each run along the level at interpolated crossings", () => {
  const id = (v: number) => v;
  const pts = [
    { t: 0, price: 9 },
    { t: 10, price: 11 },
    { t: 20, price: 13 },
    { t: 30, price: 9 },
  ];
  // Above 10: from the crossing at t=5 to the one at t=27.5, shut along y=10.
  assert.equal(bandPath(pts, 10, 1, id, id), "M5 10L10 11L20 13L27.5 10L27.5 10L5 10Z");
  assert.equal(bandPath(pts, 20, 1, id, id), "", "never above: no band");
  assert.equal(bandPath([{ t: 0, price: 12 }], 10, 1, id, id), "", "one point is no area");
  assert.equal(
    bandPath(
      [
        { t: 0, price: 10 },
        { t: 10, price: 10 },
      ],
      10,
      1,
      id,
      id,
    ),
    "",
    "on the level is not above it",
  );
});

test("from: starts exactly at t0, interpolated", () => {
  const pts = [
    { t: 0, price: 10 },
    { t: 10, price: 20 },
    { t: 20, price: 30 },
  ];
  assert.deepEqual(from(pts, 5), [
    { t: 5, price: 15 },
    { t: 10, price: 20 },
    { t: 20, price: 30 },
  ]);
  assert.equal(from(pts, 0), pts);
  assert.equal(from(pts, -5), pts);
});

test("fitY: pads the span by head, with a floor for a flat line", () => {
  assert.deepEqual(fitY([100, 200]), [92, 208]);
  assert.deepEqual(fitY([5, 5]), [4.5, 5.5]);
});

test("priceTicks: at most max round levels inside the domain, at SOL and BTC scales", () => {
  for (const [lo, hi] of [
    [141.2, 211.4],
    [181.37, 196.55],
    [104_000, 122_500],
    [0.0012, 0.0019],
  ] as const) {
    const ts = priceTicks([lo, hi]);
    assert.ok(ts.length >= 1 && ts.length <= 5, `${lo}-${hi}: ${ts}`);
    for (const t of ts) assert.ok(t >= lo && t <= hi, `${t} inside ${lo}-${hi}`);
    const steps = ts.slice(1).map((t, i) => Number((t - ts[i]).toPrecision(6)));
    assert.ok(new Set(steps).size <= 1, `even steps: ${steps}`);
  }
  assert.deepEqual(priceTicks([180, 200]), [180, 185, 190, 195, 200]);
  assert.deepEqual(priceTicks([5, 5]), []);
});

test("timeTicks: minutes for a night, midnights (as days) for the days view", () => {
  const night = timeTicks([T0, T0 + 20 * 60]);
  assert.deepEqual(
    night.map((n) => n.label),
    ["21:00", "21:05", "21:10", "21:15", "21:20"],
  );
  const days = timeTicks([T0, T0 + 4 * 86_400]);
  assert.ok(days.length >= 1 && days.length <= 5);
  for (const d of days) assert.equal(d.t % 86_400, 0, "a midnight");
  assert.equal(days[0].label, dayLabel(days[0].t));
  assert.equal(dayLabel(1760140800), "Oct 11");
});
