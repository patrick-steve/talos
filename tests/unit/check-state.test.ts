// The address check's state machine and copy rules: inline invalid input, real steps in order, empty and error with
// retry, the 10 cap, and every result line saying "simulation" with no em dash and no address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAddress, reduce, type Action, type State } from "../../app/src/check/state.js";
import * as copy from "../../app/src/check/copy.js";
import { MAX_LIQUIDATIONS, summarize, type Checked, type Liquidation, type Replay } from "../../sdk/src/replay.js";

const ADDR = "0xF4349a87d8c71a517ecadbefbbc4b0db70fc6108";
const run = (...as: Action[]) => as.reduce<State>(reduce, { kind: "idle" });
const liq: Liquidation = { coin: "BTC", side: "long", q: 0.01, time: 1_791_433_213_947, markPx: 82359, openedAt: null };
const base: Checked = {
  liq,
  outcome: "saved",
  margin: 16.4,
  leverage: 54.8,
  from: 1_791_429_613,
  alarm: 1_791_429_613,
  landed: 1_791_429_625,
  liqAfter: 79318.9,
  backupLiq: null,
  cutsLiq: null,
  cuts: [],
  kept: 1,
  points: [],
};
const REPLAYS: Replay[] = [
  base,
  { ...base, cuts: [1_791_430_000], kept: 0.75 },
  { ...base, outcome: "cut", backupLiq: 1_791_433_000, cuts: [1_791_431_000, 1_791_431_060], kept: 0.5625 },
  {
    ...base,
    outcome: "tooFast",
    fast: "beforeLanding",
    landed: null,
    backupLiq: 1_791_429_620,
    cutsLiq: 1_791_429_620,
  },
  { ...base, outcome: "tooFast", fast: "beforeLanding", alarm: null, landed: null, backupLiq: 1_791_429_620 },
  { ...base, outcome: "tooFast", fast: "outrun", backupLiq: 1_791_429_700, cutsLiq: 1_791_429_700 },
  ...(["gap", "noPair", "basis", "fetch", "recent"] as const).map((why): Replay => ({ liq, outcome: "unknown", why })),
];

test("addresses: 0x and 40 hex characters, spaces trimmed", () => {
  assert.ok(isAddress(ADDR) && isAddress(` ${ADDR} `));
  for (const bad of ["0x123", "", ADDR.slice(2), `${ADDR}0`, ADDR.replace("F", "G")]) assert.ok(!isAddress(bad), bad);
});

test("an invalid input stays inline and never starts loading", () => {
  const s = run({ type: "submit", input: "0x123" });
  assert.deepEqual(s, { kind: "invalid", input: "0x123" });
  assert.deepEqual(reduce(s, { type: "found", n: 3, since: null }), s, "no run to report on");
});

test("a valid address loads through the three steps in order, then shows results", () => {
  const s1 = run({ type: "submit", input: ` ${ADDR} ` });
  assert.deepEqual(s1, {
    kind: "loading",
    address: ADDR.toLowerCase(),
    step: 1,
    found: null,
    since: null,
    slow: false,
  });
  const s2 = reduce(s1, { type: "found", n: 3, since: null });
  assert.equal(s2.kind === "loading" && s2.step, 2);
  const s3 = reduce(reduce(s2, { type: "slow" }), { type: "replaying" });
  assert.deepEqual(s3, { kind: "loading", address: ADDR.toLowerCase(), step: 3, found: 3, since: null, slow: true });
  const done = reduce(s3, { type: "done", results: REPLAYS.slice(0, 3) });
  assert.equal(done.kind === "results" && done.found, 3, "the count from the found step");
  assert.deepEqual(reduce(done, { type: "fail" }), done, "a late event changes nothing");
});

test("zero liquidations is the empty state; a failure is the error state, and retry loads again", () => {
  assert.deepEqual(run({ type: "submit", input: ADDR }, { type: "found", n: 0, since: null }), {
    kind: "empty",
    address: ADDR.toLowerCase(),
    since: null,
  });
  const err = run({ type: "submit", input: ADDR }, { type: "fail" });
  assert.deepEqual(err, { kind: "error", address: ADDR.toLowerCase() });
  assert.equal(reduce(err, { type: "retry" }).kind, "loading");
  assert.equal(run({ type: "retry" }).kind, "idle", "nothing to retry");
});

test("over 10 found, the summary says how many were left out", () => {
  const s = summarize(REPLAYS.slice(0, MAX_LIQUIDATIONS));
  assert.equal(
    copy.summary(s, MAX_LIQUIDATIONS, 14).cap,
    "Showing the newest 10 of 14 liquidations found in the last 90 days.",
  );
  assert.equal(copy.summary(s, 3, 3).cap, null);
});

test("a history cut at 10,000 fills names the date it reaches back to, not 90 days", () => {
  const since = Date.parse("2026-10-02T12:00:00Z");
  const s = summarize(REPLAYS.slice(0, MAX_LIQUIDATIONS));
  assert.equal(
    copy.summary(s, MAX_LIQUIDATIONS, 14, since).cap,
    "Showing the newest 10 of 14 liquidations found since Oct 2, 2026.",
  );
  assert.equal(copy.EMPTY.headline(since), "No liquidations found since Oct 2, 2026. Nice.");
  assert.equal(copy.EMPTY.headline(null), "No liquidations found in the last 90 days. Nice.");
  const empty = run({ type: "submit", input: ADDR }, { type: "found", n: 0, since });
  assert.equal(empty.kind === "empty" && empty.since, since);
});

test("the summary counts both moves", () => {
  const s = summarize(REPLAYS);
  const t = copy.summary(s, REPLAYS.length, REPLAYS.length);
  assert.equal(t.headline, "Talos would have kept 3 of your 6 liquidated positions open.");
  assert.equal(
    t.sub,
    "2 by the backup alone, at full size · 1 only with the cuts, at 56% of size on average · 3 too fast for either · 5 couldn't check",
  );
  assert.match(copy.summary(summarize(REPLAYS.slice(6)), 5, 5).headline, /couldn't check any of these 5/);
});

test("each card says what happened, with both rows", () => {
  const [saved, savedCut, cut, fast, jump, outrun, gap] = REPLAYS.map((r) => copy.card(r));
  assert.equal(saved.word, "Saved by the backup.");
  // The alarm on the replay's first second is not lead time: the card says the position started inside it.
  assert.match(saved.story[0], /^The position was already inside the alarm when the replay starts \(03:20:13\)/);
  assert.doesNotMatch(saved.story[0], /before your real liquidation/);
  const later = copy.card({ ...base, from: base.from - 600 });
  assert.match(later.story[0], /^Alarm 03:20:13, backup landed 03:20:25, 60 min before your real liquidation\./);
  assert.match(saved.story[0], /moved to \$79,319/);
  assert.deepEqual(saved.rows, [
    ["Backup only", "survived"],
    ["Backup + cuts", "not needed"],
  ]);
  assert.match(savedCut.story[1], /^Talos also cut once here; looking back, the backup alone would have been enough/);
  assert.deepEqual(savedCut.rows[1], ["Backup + cuts", "survived at 75% of size"]);
  assert.equal(cut.word, "Saved by the cuts.");
  assert.match(cut.story[1], /^Talos cut 2 times; you'd have stayed in at 56% of your size\.$/);
  assert.deepEqual(cut.rows[0], ["Backup only", "liquidated at 04:16:40"]);
  assert.match(fast.story[0], /took 7 s/);
  assert.match(jump.story[0], /before any alarm could fire/);
  assert.match(outrun.story[0], /faster than one 25% cut a minute could follow/);
  assert.equal(gap.word, "Couldn't check.");
  assert.deepEqual(gap.rows, []);
  assert.match(saved.head, /^BTC long, about 55x · liquidated Oct 8, 2026, 04:20:13 UTC$/);
});

test("copy rules: simulation on every result, no em dash, never an address", () => {
  const s = summarize(REPLAYS);
  const sum = copy.summary(s, REPLAYS.length, 14);
  const cards = REPLAYS.map((r) => copy.card(r));
  const results = [sum.caveat, copy.share(s), copy.share(null), ...cards.flatMap((c) => (c.caveat ? [c.caveat] : []))];
  for (const line of results) assert.match(line, /simulation/i, line);
  assert.ok(copy.METHOD[0].startsWith("This check is a simulation."));
  assert.match(copy.EXPLAINER.outro, /simulation/);
  const everything = [
    ...Object.values(sum),
    copy.share(s),
    copy.share(null),
    ...cards.flatMap((c) => [c.head, c.word, ...c.story, ...c.rows.flat(), c.caveat]),
    ...copy.METHOD,
    copy.EXPLAINER.intro,
    ...copy.EXPLAINER.steps.flat(),
    copy.EXPLAINER.outro,
    copy.INVALID,
    copy.FAILED,
    ...copy.STEPS,
    copy.EMPTY.headline(null),
    copy.EMPTY.sub,
    copy.SAMPLE_LABEL,
  ].filter((x): x is string => typeof x === "string");
  for (const line of everything) {
    assert.doesNotMatch(line, /—/, line);
    assert.doesNotMatch(line, /0x[0-9a-f]{6}/i, line);
  }
  for (const line of [...Object.values(sum), copy.share(s), copy.share(null)].filter((x) => typeof x === "string"))
    assert.doesNotMatch(line as string, /0x/, line as string);
});

test("when every checked position lands in one bucket, the summary drops the breakdown", () => {
  const all = summarize([REPLAYS[0], REPLAYS[1]]);
  const t = copy.summary(all, 2, 2);
  assert.equal(t.headline, "Talos would have kept 2 of your 2 liquidated positions open.");
  assert.equal(t.sub, null);
  assert.match(t.caveat, /^Simulation/);
  assert.equal(copy.summary(summarize([REPLAYS[0], REPLAYS[6]]), 2, 2).sub, "1 couldn't check");
});
