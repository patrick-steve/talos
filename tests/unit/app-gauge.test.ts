// The shield gauge's pure helpers (clamping, ring arcs, size, readings, glyphs, the label) and the favicon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  arc,
  bossRadius,
  clamp01,
  gaugeLabel,
  gaugeReading,
  GLYPH,
  SHIELD,
  STATE_WORD,
  type GaugeState,
} from "../../app/src/gauge.js";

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

test("the label adds the size only when the position has shrunk", () => {
  assert.equal(
    gaugeLabel(0.16, 0, "saved", 0.18),
    "Talos gauge: 16% from liquidation, reserve 0%, size 18%, Still open",
  );
});

test("bossRadius is area-true with a visible floor", () => {
  assert.equal(bossRadius(), SHIELD.boss);
  assert.equal(bossRadius(1), SHIELD.boss);
  assert.ok(Math.abs(bossRadius(0.18) - SHIELD.boss * Math.sqrt(0.18)) < 1e-12);
  assert.ok(Math.abs((bossRadius(0.18) / SHIELD.boss) ** 2 - 0.18) < 1e-12, "area ratio 0.18");
  assert.equal(bossRadius(0), SHIELD.bossMin);
  assert.equal(bossRadius(Number.NaN), SHIELD.bossMin);
});

test("all seven states have a word and a glyph", () => {
  const states = Object.keys(STATE_WORD) as GaugeState[];
  assert.equal(states.length, 7);
  for (const s of states) {
    assert.ok(STATE_WORD[s].length > 0, s);
    assert.match(GLYPH[s], /^M/, s);
  }
  assert.equal(new Set(Object.values(GLYPH)).size, 7, "no two states share a glyph");
});

test("the reading names the percent above liq and the liq price, never below zero", () => {
  assert.equal(gaugeReading(210, 181), "price 16% above liq $181");
  assert.equal(gaugeReading(170, 181), "price 0% above liq $181");
});

test("the favicon is an SVG that index.html links, with a meta description", () => {
  const read = (path: string) => readFileSync(new URL(`../../app/${path}`, import.meta.url), "utf8");
  const svg = read("public/favicon.svg");
  assert.match(svg, /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /viewBox="0 0 200 200"/);
  assert.ok(svg.includes(`d="${SHIELD.small.mark}"`), "drawn from the small logo's mark");
  // Its numbers are written out by hand, so check them against SHIELD.small: a geometry change must update the file.
  const rim = arc(1, SHIELD.rim, SHIELD.small.open);
  const r2 = (v: number) => Number(v.toFixed(2));
  assert.ok(svg.includes(`r="${SHIELD.rim}"`), "rim radius");
  assert.ok(svg.includes(`stroke-width="${SHIELD.small.rimWidth}"`), "small rim width");
  assert.ok(svg.includes(`stroke-dasharray="${r2(rim.dash)} ${r2(rim.gap)}"`), "rim opening");
  assert.ok(svg.includes(`stroke-dashoffset="${r2(rim.offset)}"`), "opening centred at 12 o'clock");
  assert.ok(svg.includes(`r="${SHIELD.boss}"`), "boss");
  const html = read("index.html");
  assert.match(html, /rel="icon"[^>]*href="\/favicon\.svg"/);
  assert.match(html, /<meta\s+name="description"\s+content="[^"]+"/);
});
