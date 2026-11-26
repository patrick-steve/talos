// The landing story's model: Act 1's arithmetic from the data, which marks each step shows, the caveats, time labels
// and the copy rules (no em dashes, none of the "not on the page" words).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  buildStory,
  endFrame,
  facts,
  hm,
  liqPrice,
  pnlAt,
  stepSummary,
  timeLabel,
  type StepState,
} from "../../app/src/landing/story.js";

const read = (name: string) => readFileSync(new URL(`../../app/src/landing/${name}`, import.meta.url), "utf8");
const data = JSON.parse(read("story-data.json"));
const daily = JSON.parse(read("sol-daily.json"));
const steps = buildStory(data, daily, "UTC");
const f = facts(data, daily);
const utc = (hms: string) => Date.parse(`2025-10-10T${hms}Z`) / 1000;
const text = (s: StepState) => s.lines.map((l) => l[1]).join(" ");
const ends = (s: StepState) => {
  const v = endFrame(s);
  return [v.marks.end, ...v.lanes.map((l) => l.end)].filter((e) => e !== undefined);
};

test("Act 1's arithmetic: liq $181.4, $141.2 once the backup lands less CCTP fees, +$62 at the Oct 13 close", () => {
  assert.equal(f.liqBefore.toFixed(1), "181.4");
  assert.equal(f.liqAfter.toFixed(1), "141.2");
  assert.equal(f.monday.close, 208.69);
  assert.equal(Math.round(f.pnl), 62);
  // The sim's own formula on round numbers: a 10x long at $200 with $100 of margin.
  assert.equal(liqPrice(200, 1000, 100, 0.025).toFixed(4), (900 / 5 / 0.975).toFixed(4));
  assert.equal(pnlAt(200, 1000, 210), 50);
  // With the backup the line sits below every daily low of the weekend, so the trade stays open to Monday.
  assert.ok(f.liqAfter < Math.min(...daily.days.map((d: { low: number }) => d.low)));
  const all = steps.map(text).join(" ");
  assert.match(all, /liq \$181\.4 → \$141\.2 \(our arithmetic\)/);
  assert.match(all, /\+\$62 on \$1,000 at the Oct 13 close: our arithmetic, before fees and funding/);
});

test("Act 2: six cuts leave 18% of the size; parked margin dies 4 s after cut three", () => {
  assert.equal(f.act2.cuts.length, 6);
  assert.equal(Math.round(f.act2.left * 100), 18);
  assert.ok(Math.abs(f.act2.left - 0.75 ** 6) < 1e-9);
  const line = f.act2.line.map((p) => p.price);
  assert.ok(line[line.length - 1] < line[0], "each move pushes the Talos liquidation line away");
  const all = steps.map(text).join(" ");
  assert.match(all, /Talos cuts 25%\. Then again\. Six times\./);
  assert.match(all, /Parked margin dies 4 s after cut three\./);
  assert.match(all, /still open\. 18% of the size\./);
});

test("the copy's claims hold on the data: SOL falls $20 within minutes of 9:12 p.m.", () => {
  const brk = utc("21:12:00");
  const fall = data.act1.points
    .filter((p: number[]) => p[0] >= brk && p[0] <= brk + 15 * 60)
    .map((p: number[]) => p[1]);
  assert.ok(fall[0] - Math.min(...fall) >= 20, "a $20 fall within 15 minutes");
  assert.match(text(steps[1]), /^9:12 p\.m\. Something breaks\./);
  assert.match(text(steps[2]), /9:14:21 p\.m\. Liquidated\. Your \$100 is gone\./);
});

test("buildStory: no liquidated mark before Scene 3, no blue before Scene 5, green only in Scenes 5-6", () => {
  for (const s of steps) {
    const shown = ends(s);
    if (s.scene < 3) assert.equal(shown.length, 0, `scene ${s.scene} shows no outcome`);
    if (s.scene < 5) {
      assert.equal(s.marks.alarm, undefined);
      assert.equal(s.marks.backup, undefined);
      assert.equal(s.marks.cuts, undefined);
      assert.equal(s.marks.liq.length, 1, "no slide");
    }
    if (shown.some((e) => e.kind === "open")) assert.ok(s.scene >= 5, `green in scene ${s.scene}`);
  }
  assert.equal(ends(steps[2])[0]?.kind, "liquidated");
  assert.equal(ends(steps[2])[0]?.t, utc("21:14:21"));
  assert.equal(ends(steps[3])[0]?.kind, "liquidated", "the zoom out keeps the red mark");
  // The line reaches the liq line at the red mark: the liquidation second keeps its low.
  const at = data.act1.points.find((p: number[]) => p[0] === f.liquidated);
  assert.ok(at[1] <= Math.round(f.liqBefore * 100) / 100, `price ${at[1]} at the liquidation`);
  assert.match(stepSummary(steps[3]), /from Oct 10 to Oct 13/, "the zoom out says it spans days");
});

test("buildStory: Scene 5 rewinds, the alarm and the backup come in order, the liq line slides, still open", () => {
  const five = steps.filter((s) => s.scene === 5);
  assert.equal(five[0].from, data.act1.points[data.act1.points.length - 1][0], "rewinds from the night's end");
  assert.ok(five[0].now < five[0].from);
  const [a, b, c, d] = five.map((s) => endFrame(s));
  assert.equal(a.marks.alarm, undefined);
  assert.equal(b.marks.alarm, utc("21:12:29"));
  assert.equal(b.marks.liq.length, 1);
  assert.equal(c.marks.liq.length, 2);
  assert.deepEqual(c.marks.backup, { from: utc("21:12:29"), to: utc("21:12:41") });
  assert.equal(d.marks.end?.kind, "open");
  const low = Math.min(...data.act1.points.map((p: number[]) => p[1]));
  assert.ok(
    d.points.some((p) => p.price === low),
    "'the wick passes' shows the night's low",
  );
  assert.equal(ends(five[4])[0]?.kind, "open", "Monday: still open");
});

test("buildStory: Scene 6 draws three lanes on one line, six cuts and 'still open, 18% of size'", () => {
  const six = steps.filter((s) => s.scene === 6);
  for (const s of six)
    assert.deepEqual(
      s.lanes.map((l) => l.id),
      ["none", "parked", "talos"],
    );
  const first = endFrame(six[0]);
  assert.equal(first.lanes.filter((l) => l.end).length, 0);
  assert.equal(endFrame(six[1]).lanes.find((l) => l.id === "none")?.end?.t, utc("19:29:37"));
  const last = endFrame(six[six.length - 1]);
  assert.equal(last.marks.cuts?.length, 6);
  assert.equal(last.lanes.find((l) => l.id === "parked")?.end?.t, utc("21:14:17"));
  assert.deepEqual(last.lanes.find((l) => l.id === "talos")?.end, {
    t: six[six.length - 1].now,
    kind: "open",
    note: "18% of size",
  });
  assert.match(stepSummary(six[six.length - 1]), /Talos: still open, 18% of size/);
});

test("every replay step says simulation, and the end frame never draws past the step's time", () => {
  for (const s of steps) {
    assert.match(s.caveat, /^simulation: /);
    const v = endFrame(s);
    for (const line of [v.points, ...v.lanes.map((l) => l.points)]) assert.ok(line[line.length - 1].t <= s.now);
    if (v.marks.backup) assert.ok(v.marks.backup.to <= s.now);
  }
});

test("times read in UTC and in the visitor's zone", () => {
  assert.equal(hm(utc("21:14:21")), "9:14:21 p.m.");
  assert.equal(hm(utc("18:00:00")), "6:00 p.m.");
  assert.equal(timeLabel(utc("21:00:00"), "UTC"), "9:00 p.m. UTC");
  assert.equal(timeLabel(utc("21:00:00"), "Asia/Kolkata"), "9:00 p.m. UTC (Sat 2:30 a.m. your time)");
  assert.equal(timeLabel(utc("21:00:00"), "America/New_York"), "9:00 p.m. UTC (5:00 p.m. your time)");
  assert.match(text(buildStory(data, daily, "Asia/Kolkata")[0]), /Friday, Oct 10, 2025, 9:00 p\.m\. UTC \(Sat 2:30/);
});

// 08 §4 and 09 §6, "not on the page": words the story must never use.
const BANNED =
  /\b(safe|secure|audited|trustless|insured|risk-free|never|protect(ed)?|guaranteed|instant|crash-proof|yield|AI-powered|7 seconds|7\.4 s|credited in 1 s|live on mainnet|beats parking|can't cost you a cent|earns while it waits)\b/i;

test("copy: no em dashes and none of the banned words", () => {
  const copy = [...steps.flatMap((s) => [text(s), s.caveat, stepSummary(s)])];
  const sources = readdirSync(new URL("../../app/src/landing/", import.meta.url))
    .filter((n) => /\.(tsx?|css)$/.test(n))
    .map(read);
  for (const s of [...copy, ...sources]) assert.ok(!s.includes("—"), `em dash in: ${s.slice(0, 60)}`);
  for (const s of copy) assert.ok(!BANNED.test(s), `banned word in: ${s}`);
});
