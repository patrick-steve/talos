// Landing scenes 7-12 (app/src/sections/): the race rows come from oct10-lanes.json in story order, the SDK snippet is
// the README's block, and the copy keeps the numbers rules (no em dash, "simulation" by every replay number).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as copy from "../../app/src/sections/copy.js";
import { cutCost, race, snippet } from "../../app/src/sections/race.js";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const lanes = JSON.parse(read("sim/out/oct10-lanes.json"));
const readme = read("README.md");
const rows = race(lanes.totals);
const cost = cutCost(lanes.summary);

test("race rows are the totals in story order, each a share of n", () => {
  assert.deepEqual(
    rows.map((r) => [r.id, r.lost, r.n]),
    [
      ["none", 375, 864],
      ["static", 84, 864],
      ["rescueOnly", 84, 864],
      ["talos", 0, 864],
    ],
  );
  for (const r of rows) assert.equal(r.share, lanes.totals[r.id] / lanes.totals.n);
  assert.equal(copy.PROOF.lost(rows[0]), "375 of 864 liquidated");
});

test("what the cuts cost comes from the summary cells", () => {
  assert.equal(cost.cut, 287);
  assert.deepEqual([cost.least.coin, cost.least.lev, cost.least.side], ["SOL", 20, "long"]);
  assert.equal(Math.round(cost.least.avgExposureAfterShrink! * 100), 27);
  assert.equal(Math.round(cost.most.avgExposureAfterShrink! * 100), 75);
  assert.match(copy.PROOF.reading(rows, cost)[1], /about 27% \(SOL 20x longs\) to 75% \(/);
});

test("the SDK snippet is the README's ts block under SDK, verbatim", () => {
  const block = readme.split("## SDK")[1].split("```ts\n")[1].split("\n```")[0];
  assert.equal(snippet(readme), block);
  assert.match(snippet(readme), /^import \{ Transaction \} from "@solana\/web3\.js";/);
  assert.throws(() => snippet("# no SDK section"), /no ts block/);
});

const all = [
  ...Object.values(copy.HOOK),
  copy.HOW.title,
  copy.HOW.intro,
  ...copy.HOW.stops.flat(),
  ...copy.HOW.cut,
  ...copy.HOW.why(84, 84),
  copy.HOW.foot,
  copy.PROOF.title,
  copy.PROOF.intro(864),
  ...copy.PROOF.reading(rows, cost),
  copy.PROOF.caveat,
  ...copy.MEASURED.rows(375).flatMap((r) => [r.text, r.caveat]),
  copy.TRUST.title,
  ...copy.TRUST.columns.flatMap(([h, items]) => [h, ...items]),
  ...copy.TRUST.limits,
  ...Object.values(copy.TRY),
  ...Object.values(copy.PATHS).flatMap((p) => [p.tag, p.body, p.cta]),
  copy.WALLETS.title,
  ...copy.ANSWERS(84, 864, 0).flat(),
  copy.FOOTER.tagline,
  copy.FOOTER.myth,
  copy.FOOTER.notice,
];

// 08 section 4 and 09 section 6, "not on the page".
const BANNED =
  /\b(safe|secure|audited|trustless|insured|risk-free|never|protected|guaranteed|instant|crash-proof|yield|AI-powered|7 seconds|credited in 1 s|live on mainnet|beats parking|shows the full rescue)\b/i;

test("copy: no em dashes, no banned words, and every replay number says simulation", () => {
  const sources = ["app/src/sections/", "app/src/sandbox/"].flatMap((d) =>
    readdirSync(new URL(`../../${d}`, import.meta.url)).map((f) => read(d + f)),
  );
  for (const s of [...all, ...sources]) assert.ok(!s.includes("—"), `em dash in: ${s.slice(0, 60)}`);
  for (const s of all) assert.ok(!BANNED.test(s), `banned word in: ${s}`);
  const replayed = [
    copy.PROOF.intro(864),
    ...copy.PROOF.reading(rows, cost),
    copy.HOW.why(84, 84)[2],
    copy.ANSWERS(84, 864, 0)[1][1],
    copy.MEASURED.rows(375)[2].caveat,
  ];
  for (const s of replayed) assert.match(s, /simulat(ion|ed)/i, s);
});
