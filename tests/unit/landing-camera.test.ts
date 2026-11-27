// The story's camera: the line never steps back except on the rewind, and the y-domain frames the price, not a
// liquidation line the backup moved far away (F-26 round 3 critique, P1 and P2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dur, endOf, fitStep, frames, plan, type Frame } from "../../app/src/landing/camera.js";
import { parseDuration } from "../../app/src/motion.js";
import { buildStory } from "../../app/src/landing/story.js";

const read = (name: string) => readFileSync(new URL(`../../app/src/landing/${name}`, import.meta.url), "utf8");
const steps = buildStory(JSON.parse(read("story-data.json")), JSON.parse(read("sol-daily.json")), "UTC");
// The durations come from tokens.css, the same values the page reads, so the test cannot drift from them.
const tokens = readFileSync(new URL("../../app/src/tokens.css", import.meta.url), "utf8");
const ms = (name: string) => {
  const v = new RegExp(`--dur-${name}:\\s*([^;]+);`).exec(tokens)?.[1];
  assert.ok(v, `tokens.css --dur-${name}`);
  return parseDuration(v, NaN);
};
const D = Object.fromEntries(
  ["draw", "crash", "hold", "punch", "zoom", "rewind", "beat", "glide", "slow", "fast"].map((n) => [n, ms(n)]),
) as ReturnType<typeof dur>;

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

test("a plan interrupted partway still lands on the next step's end frame, fade and glide included", () => {
  for (let i = 1; i < steps.length - 1; i++) {
    const a = endOf(steps, i - 1);
    const run = frames(a, plan(steps, a, i, D));
    // Every frame of the running plan is a place a scroll can interrupt it.
    for (const f of run.filter((_, j) => j % 3 === 1)) {
      for (const next of [i + 1, i - 1]) {
        const out = frames(f, plan(steps, f, next, D));
        assert.deepEqual(out[out.length - 1], endOf(steps, next), `step ${i - 1} to ${i}, interrupted for ${next}`);
      }
    }
  }
  const mid = (fr: Frame[], key: "fade" | "glide") => fr.some((f) => f[key] > 0 && f[key] < 1);
  const cut = steps.findIndex((s, i) => i > 0 && (s.series === "act2") !== (steps[i - 1].series === "act2"));
  assert.ok(mid(frames(endOf(steps, cut - 1), plan(steps, endOf(steps, cut - 1), cut, D)), "fade"), "a cut fades");
});
