// The address check's inputs: recorded real responses (tests/fixtures/check/) parsed into liquidations and 1 s paths,
// plus paging and the coin -> Binance pair map.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FILLS_PER_PAGE,
  KLINES_PER_PAGE,
  MAX_FILLS,
  MAX_GAP_SECS,
  binanceSymbol,
  liquidationsFromFills,
  maintenanceRates,
  pageFills,
  pageKlines,
  pathFromKlines,
  type Fill,
  type Kline,
} from "../../sdk/src/replay.js";

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/check/${name}`, import.meta.url), "utf8"));
// A public address, found in the HLP liquidator's public fills (userFillsByTime, 2026-11-27, last 90 days).
const USER = "0xf4349a87d8c71a517ecadbefbbc4b0db70fc6108";
const fills = fixture<Fill[]>("user-fills.json");
const iso = (ms: number) => new Date(ms).toISOString();

test("a real fills response gives the address's own liquidations, newest first", () => {
  const ls = liquidationsFromFills(fills, USER);
  assert.deepEqual(
    ls.map((l) => `${l.coin} ${l.side}`),
    ["ENA long", "NEAR long", "MET short", "ENA long", "BTC long", "BTC long", "ARB short"],
  );
  const btc = ls[4];
  assert.deepEqual(btc, {
    coin: "BTC",
    side: "long",
    q: 0.01083,
    time: Date.parse("2026-10-08T04:20:13.947Z"),
    markPx: 82359,
    openedAt: Date.parse("2026-10-07T17:09:49.964Z"),
  });
  assert.equal(ls[6].q, -107.2);
  assert.equal(iso(ls[6].time), "2026-09-06T00:16:47.190Z");
  assert.deepEqual(liquidationsFromFills(fills, USER.toUpperCase().replace("0X", "0x")), ls, "case-insensitive");
});

test("a liquidator's side of a fill names someone else, so it is not this address's liquidation", () => {
  assert.deepEqual(liquidationsFromFills(fills, "0x0000000000000000000000000000000000000002"), []);
  const theirs = fills.map((f) =>
    f.liquidation ? { ...f, liquidation: { ...f.liquidation, liquidatedUser: "0xabc" } } : f,
  );
  assert.deepEqual(liquidationsFromFills(theirs, USER), []);
});

test("spot fills are skipped: a real response with only a spot fill has no liquidations", () => {
  const spot = fixture<Fill[]>("no-liquidations-fills.json");
  assert.equal(spot[0].coin, "@272");
  const asLiq = spot.map((f) => ({ ...f, liquidation: { liquidatedUser: USER, markPx: "1", method: "market" } }));
  assert.deepEqual(liquidationsFromFills(asLiq, USER), []);
});

test("fills of one coin within a minute are one liquidation; the first holds the size", () => {
  const first = fills.find((f) => f.coin === "BTC" && f.liquidation && f.time > Date.parse("2026-10-01"))!;
  const part = (dt: number, tid: number): Fill => ({ ...first, time: first.time + dt, startPosition: "0.005", tid });
  const grouped = liquidationsFromFills([...fills, part(20_000, 1), part(70_000, 2)], USER);
  assert.equal(grouped.filter((l) => l.coin === "BTC").length, 2, "the 70 s fill chains onto the 20 s one");
  const apart = liquidationsFromFills([...fills, part(61_000, 3)], USER).filter((l) => l.coin === "BTC");
  assert.equal(apart.length, 3);
  assert.equal(apart[0].q, 0.005);
  assert.equal(apart[1].q, 0.01083);
});

test("fills page forward until a short or empty page, or 10,000 fills; a split burst is kept once", async () => {
  const page = (t: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...fills[0], time: t + i, tid: t + i }));
  const starts: number[] = [];
  const pages = [page(0, FILLS_PER_PAGE), page(FILLS_PER_PAGE - 1, 10)]; // the second re-asks from the last ms
  const all = await pageFills(async (t) => (starts.push(t), pages.shift() ?? []), 0);
  assert.deepEqual(starts, [0, FILLS_PER_PAGE - 1]);
  assert.equal(all.length, FILLS_PER_PAGE + 9);
  assert.equal(new Set(all.map((f) => f.tid)).size, all.length);

  let calls = 0;
  const empty = await pageFills(async () => (calls++, calls === 1 ? page(0, FILLS_PER_PAGE) : []), 0);
  assert.equal(empty.length, FILLS_PER_PAGE);
  assert.equal(calls, 2);

  calls = 0;
  const capped = await pageFills(async (t) => (calls++, page(t + 1, FILLS_PER_PAGE)), 0);
  assert.equal(capped.length, MAX_FILLS);
  assert.equal(calls, MAX_FILLS / FILLS_PER_PAGE);
});

test("a real 1 s kline response parses to per-second lo/hi/close", () => {
  const rows = fixture<Kline[]>("btc-klines.json");
  const from = rows[0][0] / 1000;
  const p = pathFromKlines(rows, from, from + rows.length)!;
  assert.equal(p.cl.length, 60);
  const at = Date.parse("2026-10-08T04:20:13Z") / 1000 - from; // the BTC liquidation's second
  assert.deepEqual([p.lo[at], p.hi[at], p.cl[at]], [82328.41, 82368.9, 82368.89]);
  for (let i = 0; i < 60; i++) assert.ok(p.lo[i] <= p.cl[i] && p.cl[i] <= p.hi[i]);
});

test("a second without trades carries the close; a long gap is null; the path ends at the last trade", () => {
  const rows = fixture<Kline[]>("btc-klines.json");
  const from = rows[0][0] / 1000;
  const gapped = rows.filter((_, i) => i !== 10);
  const p = pathFromKlines(gapped, from, from + 120)!;
  assert.equal(p.cl.length, 60, "no rows after the last trade");
  assert.deepEqual([p.lo[10], p.hi[10], p.cl[10]], [p.cl[9], p.cl[9], p.cl[9]]);
  const late = rows.map((k): Kline => [k[0] + (MAX_GAP_SECS + 1) * 1000, k[1], k[2], k[3], k[4]]);
  assert.equal(pathFromKlines(late, from, from + 200), null, "no trade in the first minute");
  const split = [rows[0], [rows[0][0] + (MAX_GAP_SECS + 2) * 1000, "1", "1", "1", "1"] as Kline];
  assert.equal(pathFromKlines(split, from, from + 100), null);
  assert.equal(pathFromKlines([], from, from + 100), null);
});

test("klines page 1,000 rows at a time and stop at a short page", async () => {
  const starts: number[] = [];
  const rows = (t: number, n: number) => Array.from({ length: n }, (_, i): Kline => [t + i * 1000, "1", "1", "1", "1"]);
  const all = await pageKlines(
    async (t) => (starts.push(t), rows(t, starts.length === 1 ? KLINES_PER_PAGE : 5)),
    0,
    10_000_000,
  );
  assert.deepEqual(starts, [0, KLINES_PER_PAGE * 1000]);
  assert.equal(all.length, KLINES_PER_PAGE + 5);
});

test("coins map to Binance USDT pairs; k coins are per 1,000; spot and builder-dex coins have none", () => {
  assert.deepEqual(binanceSymbol("BTC"), { symbol: "BTCUSDT", mult: 1 });
  assert.deepEqual(binanceSymbol("kPEPE"), { symbol: "PEPEUSDT", mult: 1000 });
  for (const c of ["@272", "PURR/USDC", "xyz:TSLA"]) assert.equal(binanceSymbol(c), null, c);
});

test("maintenance rates come from a real meta response: 1 / (2 x max leverage)", () => {
  const mm = maintenanceRates(fixture("meta.json"));
  assert.equal(mm.BTC, 1 / 80);
  assert.equal(mm.MET, 1 / 6);
  assert.equal(mm.ARB, 1 / 20);
});
