// F-22: the landing story's data. Downsamples the two featured Oct 10 replays (sim/out/oct10-lanes.json) and fetches
// SOL daily closes, into small committed JSON the app imports.
//   npm run landing:data  -> app/src/landing/story-data.json, app/src/landing/sol-daily.json
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { format } from "prettier";
import { MAINT, START, loadKlines } from "./klines.js";
import {
  CCTP_FAST_FEE,
  FORWARD_FEE_USDC,
  NOTIONAL,
  RESERVE_X,
  SHRINK_FRACTION,
  SLIP,
  TAKER,
  type LaneEventKind,
} from "./lanes.js";

/** About 300 points per act: enough for a 640-unit-wide chart, small enough to ship. */
export const BUCKETS = 100;
const DAY_MS = 86_400_000;
const DAILY_FROM = Date.UTC(2025, 9, 10);
const DAILY_TO = Date.UTC(2025, 9, 13);
// [openTimeMs, open, high, low, close, ...]: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data
export const DAILY_URL = `https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1d&startTime=${DAILY_FROM}&endTime=${DAILY_TO}`;

/** `[second index, price]`, in time order, one price per second. */
export type Sample = [number, number];

/**
 * Each bucket keeps its first close, its lowest low and its highest close; the `keep` seconds (events) keep their close
 * and the `keepLow` seconds (liquidations) their low, so the line meets the liq line where the red mark sits.
 * A low wins a shared second, so every bucket low (and so the global low) survives: a wick is never smoothed away.
 */
export function downsample(
  close: number[],
  low: number[],
  keep: number[],
  buckets: number,
  keepLow: number[] = [],
): Sample[] {
  const size = Math.ceil(close.length / buckets);
  const at = new Map<number, number>();
  for (let b = 0; b < close.length; b += size) {
    const idx = Array.from({ length: Math.min(size, close.length - b) }, (_, k) => b + k);
    at.set(b, close[b]);
    const hi = idx.reduce((a, i) => (close[i] > close[a] ? i : a));
    at.set(hi, close[hi]);
  }
  for (const i of keep) at.set(i, close[i]);
  for (const i of keepLow) at.set(i, low[i]);
  at.set(close.length - 1, close[close.length - 1]);
  for (let b = 0; b < close.length; b += size) {
    let lo = b;
    for (let i = b; i < Math.min(b + size, close.length); i++) if (low[i] < low[lo]) lo = i;
    at.set(lo, low[lo]);
  }
  return [...at].sort((a, b) => a[0] - b[0]);
}

type LaneOut = { liquidated: boolean; events: { t: number; kind: LaneEventKind }[] };
type Featured = {
  lev: number;
  entryTime: string;
  entryPrice: number;
  seriesStart: string;
  close: number[];
  low: number[];
  lanes: Record<"none" | "static" | "talos", LaneOut>;
};

const unix = (iso: string) => Date.parse(iso) / 1000;

/** One act in unix seconds: the downsampled line and each lane's events, with the price at that second (a liquidation's low). */
function act(f: Featured, close: number[], low: number[], offset: number) {
  const t0 = unix(f.entryTime);
  const events = Object.fromEntries(
    (["none", "static", "talos"] as const).map((l) => [
      l,
      f.lanes[l].events.map((e) => {
        const i = offset + e.t;
        return { t: t0 + i, kind: e.kind, price: e.kind === "liquidated" ? low[i] : close[i] };
      }),
    ]),
  );
  const all = Object.values(events).flat();
  const secs = (liq: boolean) => all.filter((e) => (e.kind === "liquidated") === liq).map((e) => e.t - t0);
  const points = downsample(close, low, secs(false), BUCKETS, secs(true)).map(([i, p]) => [t0 + i, p]);
  return { entry: t0, entryPrice: f.entryPrice, lev: f.lev, points, events };
}

async function main() {
  const lanes = JSON.parse(readFileSync(new URL("./out/oct10-lanes.json", import.meta.url), "utf8"));
  const [a1, a2]: Featured[] = [lanes.featuredRescue, lanes.featured];
  // Act 2's replay series starts 30 min before its bare liquidation; fill entry -> series start from the 1 s klines.
  const k = await loadKlines("SOLUSDT");
  const e2 = (Date.parse(a2.entryTime) - START) / 1000;
  const gap = (Date.parse(a2.seriesStart) - Date.parse(a2.entryTime)) / 1000;
  if (k.cl[e2 + gap] !== a2.close[0]) throw new Error("klines and oct10-lanes.json disagree at act 2's series start");
  const story = {
    source: "sim/out/oct10-lanes.json (featuredRescue, featured) and sim/klines.ts; Binance 1 s SOLUSDT spot",
    note: lanes.meta.note,
    sim: {
      notional: NOTIONAL,
      reserveX: RESERVE_X,
      maint: MAINT.SOL,
      cctpFastFee: CCTP_FAST_FEE,
      forwardFeeUsdc: FORWARD_FEE_USDC,
      taker: TAKER,
      slip: SLIP,
      shrinkFraction: SHRINK_FRACTION,
    },
    act1: act(a1, a1.close, a1.low, 0),
    act2: act(a2, [...k.cl.slice(e2, e2 + gap), ...a2.close], [...k.lo.slice(e2, e2 + gap), ...a2.low], gap),
  };
  const res = await fetch(DAILY_URL);
  if (!res.ok) throw new Error(`Binance daily klines returned HTTP ${res.status}`);
  const rows = (await res.json()) as [number, string, string, string, string, ...unknown[]][];
  const daily = {
    source: DAILY_URL,
    note: "Binance SOLUSDT 1d candles; a day's close is its last trade before 00:00 UTC.",
    days: rows.map((r) => ({ date: new Date(r[0]).toISOString().slice(0, 10), close: +r[4], low: +r[3] })),
  };
  if (daily.days.length !== (DAILY_TO - DAILY_FROM) / DAY_MS + 1) throw new Error("expected Oct 10-13 daily candles");
  for (const [name, data] of [
    ["story-data.json", story],
    ["sol-daily.json", daily],
  ] as const) {
    const file = new URL(`../app/src/landing/${name}`, import.meta.url);
    writeFileSync(file, await format(JSON.stringify(data), { parser: "json", printWidth: 120 }));
    console.log(`wrote app/src/landing/${name}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
