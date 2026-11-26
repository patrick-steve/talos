// The chart layer's pure geometry: scales, paths, the clock, lanes and the aria label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  between,
  chartLabel,
  chartLanes,
  clock,
  extent,
  linePath,
  priceAt,
  reveal,
  scale,
  stepPath,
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
