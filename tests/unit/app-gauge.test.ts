// The shield gauge's pure helpers: clamping, ring arcs and the accessible label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { arc, clamp01, gaugeLabel, STATE_WORD, type GaugeState } from "../../app/src/gauge.js";

test("clamp01 bounds to [0, 1] and treats NaN as empty", () => {
  assert.equal(clamp01(-1), 0);
  assert.equal(clamp01(2), 1);
  assert.equal(clamp01(Number.NaN), 0);
  assert.equal(clamp01(0.4), 0.4);
});

test("arc maps 0, 0.5 and 1 to empty, half and full rings, and clamps", () => {
  const full = 2 * Math.PI * 50;
  assert.equal(arc(0, 50).dash, 0);
  assert.equal(arc(0, 50).gap, full);
  assert.equal(arc(1, 50).dash, full);
  assert.equal(arc(0.5, 50).dash, full / 2);
  assert.deepEqual(arc(-3, 50), arc(0, 50));
  assert.deepEqual(arc(7, 50), arc(1, 50));
});

test("arc skips the rim opening, centred on 12 o'clock", () => {
  const full = 2 * Math.PI * 82;
  const a = arc(1, 82, 0.1);
  assert.ok(Math.abs(a.dash - 0.9 * full) < 1e-9);
  assert.ok(Math.abs(a.gap - 0.1 * full) < 1e-9);
  assert.ok(Math.abs(a.offset + 0.05 * full) < 1e-9);
});

test("the aria label names distance, reserve and the state word, with clamped inputs", () => {
  for (const state of Object.keys(STATE_WORD) as GaugeState[]) {
    assert.equal(gaugeLabel(0.4, 0.75, state), `Talos gauge: 40% from liquidation, reserve 75%, ${STATE_WORD[state]}`);
  }
  assert.equal(gaugeLabel(-1, 9, "acting"), "Talos gauge: 0% from liquidation, reserve 100%, Talos acting");
});
