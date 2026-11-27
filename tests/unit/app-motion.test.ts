// Motion tokens are read with their units: Vite's minifier writes 1400ms as 1.4s and 700ms as .7s, and a bare
// parseFloat once turned every story tween into a 1.4 ms cut (F-26 critique, P0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inCrash, outQuart, parseDuration } from "../../app/src/motion.js";
import { activeIndex, nearestIndex } from "../../app/src/landing/active.js";

test("parseDuration reads ms and s, minified or not", () => {
  assert.equal(parseDuration("1.4s", 0), 1400);
  assert.equal(parseDuration(" .7s", 0), 700);
  assert.equal(parseDuration("1400ms", 0), 1400);
  assert.equal(parseDuration("150ms ", 0), 150);
  assert.equal(parseDuration("2s", 0), 2000);
  assert.equal(parseDuration("", 900), 900);
  assert.equal(parseDuration("fast", 900), 900);
});

test("every duration token in tokens.css parses to its own ms value", () => {
  const css = readFileSync(new URL("../../app/src/tokens.css", import.meta.url), "utf8");
  const durs = [...css.matchAll(/--dur-[\w-]+:\s*(\d+)ms/g)];
  assert.ok(durs.length >= 8);
  for (const [, ms] of durs) {
    assert.equal(parseDuration(`${ms}ms`, -1), Number(ms));
    assert.equal(parseDuration(`${Number(ms) / 1000}s`, -1), Number(ms), "the minified form");
  }
});

test("the crash accelerates and the settles decelerate, both from 0 to 1", () => {
  for (const f of [inCrash, outQuart]) assert.deepEqual([f(0), f(1)], [0, 1]);
  assert.ok(inCrash(0.5) < 0.5, "the wick's second half is faster than its first");
  assert.ok(inCrash(0.05) > 0, "the clock ticks from the first frame");
  assert.ok(outQuart(0.5) > 0.5);
});

test("the active step is Scene 1 above the first step, then the last one past the line", () => {
  assert.equal(activeIndex([549, 900, 1300], 481), 0, "phone at the top: step 1 below the line still shows Scene 1");
  assert.equal(activeIndex([-400, 300, 900], 481), 1);
  assert.equal(activeIndex([-900, -400, 100], 481), 2);
});

test("on phones the active step is the one whose words sit nearest the middle of the band under the chart", () => {
  // Stage foot at 472 on a 844 tall screen: the band's middle is 658.
  assert.equal(nearestIndex([560, 900, 1270], 658), 0, "the page opens on Scene 1, its words just under the chart");
  assert.equal(nearestIndex([300, 640, 1010], 658), 1, "a step whose words slid under the chart is no longer shown");
  assert.equal(nearestIndex([-60, 300, 700], 658), 2);
});
