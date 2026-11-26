// The alarm rule, its on-chain alarm price, the EWMA volatility and the input guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EwmaVol,
  FLOORS,
  alarmDistance,
  alarmPriceFromLiq,
  decide,
  distanceToLiq,
  floorFor,
  reserveMultiple,
  type Side,
} from "../../sdk/src/alarm.js";

const SIDES: Side[] = ["long", "short"];
const close = (a: number, b: number, eps = 1e-12) => Math.abs(a - b) < eps;

test("floor wins in calm markets, volatility wins in storms", () => {
  assert.equal(alarmDistance(0, 0.01), 0.01);
  const storm = 0.002; // 0.2% per sqrt(s)
  assert.ok(close(alarmDistance(storm, 0.01), 20 * storm * Math.sqrt(9.4)));
});

test("the alarm distance is never below the floor", () => {
  for (const floor of Object.values(FLOORS))
    for (const sigma of [0, 1e-6, 1e-4, 1e-3, 1e-2]) assert.ok(alarmDistance(sigma, floor) >= floor);
  // Calm market, mark 0.1% outside the SOL floor on either side: no rescue.
  const liqPx = 60;
  const d = floorFor("SOL") + 0.001;
  for (const side of SIDES) {
    const mark = side === "long" ? liqPx / (1 - d) : liqPx / (1 + d);
    assert.equal(decide({ side, mark, liqPx, sigma: 0, coin: "SOL" }).rescue, false, side);
  }
});

test("alarm price sits on the safe side of liq and round-trips for both sides", () => {
  assert.ok(alarmPriceFromLiq("long", 100, 0.02) > 100);
  assert.ok(alarmPriceFromLiq("short", 100, 0.02) < 100);
  for (const side of SIDES)
    for (const d of [0, 0.014, 0.5]) {
      const p = alarmPriceFromLiq(side, 100, d);
      assert.ok(close(distanceToLiq(side, p, 100), d), `${side} ${d}`);
    }
});

test("decide fires inside the alarm and not outside, fast and standard route", () => {
  // SOL long, liq 60, floor 1.4%: alarm price about 60.85
  assert.equal(decide({ side: "long", mark: 61.5, liqPx: 60, sigma: 0, coin: "SOL" }).rescue, false);
  assert.equal(decide({ side: "long", mark: 60.8, liqPx: 60, sigma: 0, coin: "SOL" }).rescue, true);
  assert.equal(decide({ side: "short", mark: 59.0, liqPx: 60, sigma: 0, coin: "SOL" }).rescue, false);
  assert.equal(decide({ side: "short", mark: 59.3, liqPx: 60, sigma: 0, coin: "SOL" }).rescue, true);
  // Standard route: floor 2.5%, so a long alarm price of about 61.54.
  const std = { liqPx: 60, sigma: 0, coin: "SOL", standardRoute: true };
  assert.equal(decide({ ...std, side: "long", mark: 61.8 }).rescue, false);
  assert.equal(decide({ ...std, side: "long", mark: 61.3 }).rescue, true);
  assert.equal(decide({ ...std, side: "short", mark: 58.3 }).rescue, false);
  assert.equal(decide({ ...std, side: "short", mark: 58.8 }).rescue, true);
  // Tau is 30 s on the standard route: the storm term uses sqrt(31).
  assert.ok(close(decide({ ...std, side: "long", mark: 61, sigma: 0.001 }).alarm, 20 * 0.001 * Math.sqrt(31)));
  // Already past liquidation: negative distance, still fires.
  const past = decide({ side: "long", mark: 59, liqPx: 60, sigma: 0, coin: "SOL" });
  assert.ok(past.distance < 0);
  assert.equal(past.rescue, true);
});

test("EWMA tracks a known volatility", () => {
  const v = new EwmaVol(300);
  let p = 100;
  let seed = 1;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const sigma = 0.0005;
  for (let s = 0; s < 5000; s++) {
    const z = Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
    p *= Math.exp(sigma * z);
    v.update(p, s * 1000);
  }
  assert.ok(v.warm);
  assert.ok(Math.abs(v.sigma - sigma) / sigma < 0.2, `sigma ${v.sigma}`);
});

test("EWMA is warm only after 60 returns", () => {
  const v = new EwmaVol();
  for (let s = 0; s <= 59; s++) v.update(100 + (s % 2), s * 1000); // first mark seeds, then 59 returns
  assert.equal(v.warm, false);
  v.update(100, 60_000);
  assert.equal(v.warm, true);
});

test("EWMA treats a multi-second gap as spread out, not one big jump", () => {
  const a = new EwmaVol(300);
  const b = new EwmaVol(300);
  a.update(100, 0);
  a.update(101, 10_000);
  b.update(100, 0);
  b.update(101, 1_000);
  assert.ok(a.sigma < b.sigma);
});

test("EWMA ignores zero, negative, non-finite and same-second marks", () => {
  const v = new EwmaVol();
  for (let s = 0; s <= 60; s++) v.update(100 + (s % 2), s * 1000);
  const { sigma, warm } = v;
  for (const bad of [0, -1, NaN, Infinity]) v.update(bad, 61_000);
  v.update(150, 60_500); // same second as the last mark
  for (const badT of [NaN, Infinity, -Infinity]) v.update(150, badT);
  assert.equal(v.sigma, sigma);
  assert.equal(v.warm, warm);
  v.update(101, 62_000);
  assert.ok(Number.isFinite(v.sigma));
});

test("a storm alarm at distance >= 1 still fires, and a long's signed alarm stays positive", () => {
  // One glitched but positive tick after an hour of calm sends sigma far past 1 / (20 * sqrt(9.4)).
  const v = new EwmaVol();
  for (let s = 0; s < 3600; s++) v.update(100, s * 1000);
  v.update(0.0001, 3_600_000);
  v.update(100, 3_601_000);
  for (const standardRoute of [false, true]) {
    const long = decide({ side: "long", mark: 95, liqPx: 94.5, sigma: v.sigma, coin: "SOL", standardRoute });
    assert.ok(long.alarm >= 1);
    assert.equal(long.rescue, true);
    assert.ok(Number.isFinite(long.alarmPrice) && long.alarmPrice > 95);
    const short = decide({ side: "short", mark: 95, liqPx: 95.5, sigma: v.sigma, coin: "SOL", standardRoute });
    assert.equal(short.rescue, true);
    assert.ok(short.alarmPrice > 0 && short.alarmPrice < 95);
  }
});

test("bad prices, sigma and distances throw RangeError", () => {
  const ok = { side: "long" as Side, mark: 61, liqPx: 60, sigma: 0, coin: "SOL" };
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.throws(() => distanceToLiq("long", bad, 60), RangeError);
    assert.throws(() => distanceToLiq("short", 60, bad), RangeError);
    assert.throws(() => alarmPriceFromLiq("long", bad, 0.01), RangeError);
    assert.throws(() => decide({ ...ok, mark: bad }), RangeError);
    assert.throws(() => decide({ ...ok, liqPx: bad }), RangeError);
  }
  for (const bad of [-1, NaN, Infinity]) {
    assert.throws(() => alarmDistance(bad, 0.01), RangeError);
    assert.throws(() => decide({ ...ok, sigma: bad }), RangeError);
  }
  for (const bad of [1, 1.5, -0.1, NaN]) {
    assert.throws(() => alarmPriceFromLiq("long", 60, bad), RangeError);
    assert.throws(() => alarmDistance(0, bad), RangeError);
  }
  for (const bad of [-0.1, NaN, Infinity]) assert.throws(() => alarmPriceFromLiq("short", 60, bad), RangeError);
  assert.equal(alarmPriceFromLiq("short", 60, 1), 30); // a short's alarm price stays positive at any distance
});

test("floors match the research and unknown markets get a wider default", () => {
  assert.equal(floorFor("BTC"), 0.01);
  assert.equal(floorFor("ETH"), 0.015);
  assert.equal(floorFor("SOL"), 0.014);
  assert.equal(floorFor("DOGE"), 0.02);
  assert.equal(floorFor("BTC", true), 0.016);
  assert.equal(floorFor("ETH", true), 0.028);
  assert.equal(floorFor("SOL", true), 0.025);
  assert.equal(floorFor("DOGE", true), 0.02);
});

test("reserve sizing formula: k = lev x (q99 + mm) - 1, never negative", () => {
  assert.ok(close(reserveMultiple(20, 0.05, 0.0125), 0.25, 1e-9));
  assert.equal(reserveMultiple(2, 0.05, 0.0125), 0);
});
