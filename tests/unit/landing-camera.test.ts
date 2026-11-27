// The story's camera: the line never steps back except on the rewind, and the y-domain frames the price, not a
// liquidation line the backup moved far away (F-26 round 3 critique, P1 and P2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { endOf, fitStep, frames, plan } from "../../app/src/landing/camera.js";
import { buildStory } from "../../app/src/landing/story.js";

const read = (name: string) => readFileSync(new URL(`../../app/src/landing/${name}`, import.meta.url), "utf8");
const steps = buildStory(JSON.parse(read("story-data.json")), JSON.parse(read("sol-daily.json")), "UTC");
const D = {
  draw: 1400,
  crash: 2600,
  hold: 150,
  punch: 240,
  zoom: 1200,
  rewind: 700,
  beat: 180,
  glide: 400,
  slow: 600,
  fast: 150,
};

test("going forward, the line's end time never decreases, act 2's cuts included", () => {
  for (let i = 1; i < steps.length; i++) {
    const a = endOf(steps, i - 1);
    if (steps[i].now < a.now || (steps[i].scene === 5 && steps[i - 1].scene === 4)) continue; // the rewind
    if (steps[i].series !== steps[i - 1].series) continue; // a cut to another series redraws from its start
    let last = a.now;
    for (const f of frames(a, plan(steps, a, i, D))) {
      assert.ok(f.now >= last - 1e-6, `step ${i - 1} to ${i}: now went back from ${last} to ${f.now}`);
      last = f.now;
    }
    assert.equal(last, steps[i].now);
  }
});

test("act 2's zoom into the cuts runs while the head advances, not before it", () => {
  const i = steps.findIndex((s) => (s.marks.cuts ?? []).filter((c) => c <= s.now).length > 1);
  const a = endOf(steps, i - 1);
  const ps = plan(steps, a, i, D);
  const zoom = ps.find((p) => p.to.x);
  assert.ok(zoom && zoom.to.now !== undefined && zoom.to.now > a.now, "the zoom phase also moves the clock");
});

test("the y-domain frames the price: the moved liq line and Talos's low lane sit off the bottom edge", () => {
  const landed = steps.findIndex((s) => s.lines.some((l) => l[1].startsWith("Backup lands from")));
  for (const i of [landed, landed + 1, landed + 2]) {
    const [lo] = fitStep(steps[i], steps[i].now);
    assert.ok(lo > 150, `step ${i}: y from ${lo.toFixed(1)}, not down at the $141 line`);
  }
  for (const i of [steps.length - 2, steps.length - 1]) {
    const [lo] = fitStep(steps[i], steps[i].now);
    assert.ok(lo > 150 && lo < 172, `act 2 step ${i}: y from ${lo.toFixed(1)}`);
  }
  // Before the backup, the liquidation line the price walks down to stays in frame.
  const [lo] = fitStep(steps[0], steps[0].now);
  assert.ok(lo < 181.4);
});
