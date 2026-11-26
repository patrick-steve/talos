// The landing story's data: downsampling keeps the extremes and every event second; the committed JSON is real and small.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { BUCKETS, DAILY_URL, downsample } from "../../sim/landing-data.js";

const file = (name: string) => new URL(`../../app/src/landing/${name}`, import.meta.url);
const story = JSON.parse(readFileSync(file("story-data.json"), "utf8"));
const daily = JSON.parse(readFileSync(file("sol-daily.json"), "utf8"));
const lanes = JSON.parse(readFileSync(new URL("../../sim/out/oct10-lanes.json", import.meta.url), "utf8"));
const utc = (iso: string) => Date.parse(`2025-10-10T${iso}Z`) / 1000;

test("downsample keeps every bucket's low and high, the events and the ends, in time order", () => {
  const close = Array.from({ length: 1000 }, (_, i) => 100 + Math.sin(i / 7) * 10);
  const low = close.map((c, i) => c - (i === 613 ? 40 : 1)); // one deep wick, mid-bucket
  const out = downsample(close, low, [5, 777], 20);
  const at = new Map(out);
  assert.equal(at.get(613), low[613]);
  assert.equal(Math.min(...out.map((s) => s[1])), Math.min(...low));
  assert.equal(Math.max(...out.map((s) => s[1])), Math.max(...close));
  assert.equal(at.get(5), close[5]);
  assert.equal(at.get(777), close[777]);
  assert.equal(out[0][0], 0);
  assert.equal(out[out.length - 1][0], 999);
  assert.ok(out.length <= 20 * 3 + 3);
  for (let i = 1; i < out.length; i++) assert.ok(out[i][0] > out[i - 1][0], "strictly increasing seconds");
});

for (const [act, key] of [
  ["act1", "featuredRescue"],
  ["act2", "featured"],
] as const) {
  test(`${act}: the real low and high, every event second, the entry and the point budget`, () => {
    const a = story[act];
    const f = lanes[key];
    const prices = a.points.map((p: number[]) => p[1]);
    assert.equal(Math.min(...prices), Math.min(...f.low));
    assert.ok(Math.max(...prices) >= Math.max(...f.close));
    assert.deepEqual(a.points[0], [Date.parse(f.entryTime) / 1000, f.entryPrice]);
    assert.ok(a.points.length <= BUCKETS * 3 + 20);
    for (let i = 1; i < a.points.length; i++) assert.ok(a.points[i][0] > a.points[i - 1][0]);
    const ts = new Set(a.points.map((p: number[]) => p[0]));
    for (const l of ["none", "static", "talos"]) {
      const want = f.lanes[l].events.map((e: { time: string }) => Date.parse(e.time) / 1000);
      assert.deepEqual(
        a.events[l].map((e: { t: number }) => e.t),
        want,
      );
      for (const t of want) assert.ok(ts.has(t), `${act} ${l} event ${t} kept`);
    }
  });
}

test("the story's event times are the Oct 10 replay's", () => {
  const t = (act: string, lane: string) => story[act].events[lane].map((e: { t: number }) => e.t);
  assert.deepEqual(t("act1", "none"), [utc("21:14:21")]);
  assert.deepEqual(t("act1", "talos"), [utc("21:12:29"), utc("21:12:41")]);
  assert.deepEqual(t("act2", "none"), [utc("19:29:37")]);
  assert.deepEqual(t("act2", "static"), [utc("21:14:17")]);
  assert.deepEqual(
    t("act2", "talos"),
    ["19:10:43", "19:10:55", "21:00:53", "21:13:00", "21:14:13", "21:15:16", "21:21:00", "21:25:16"].map(utc),
  );
  assert.equal(story.act2.points[0][0], utc("18:00:00")); // the hour before the replay series is filled in
});

test("both JSON files stay small", () => {
  assert.ok(statSync(file("story-data.json")).size + statSync(file("sol-daily.json")).size < 30_000);
});

test("SOL daily closes Oct 10-13 2025 from Binance, with the source URL", () => {
  assert.equal(daily.source, DAILY_URL);
  assert.match(daily.source, /^https:\/\/data-api\.binance\.vision\/api\/v3\/klines\?symbol=SOLUSDT&interval=1d/);
  assert.deepEqual(
    daily.days.map((d: { date: string }) => d.date),
    ["2025-10-10", "2025-10-11", "2025-10-12", "2025-10-13"],
  );
  assert.equal(daily.days[2].close, 197);
  assert.equal(daily.days[3].close, 208.69);
});
