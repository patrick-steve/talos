// Binance 1 s spot klines for the Oct 10, 2025 crash window, downloaded once and cached in sim/data/ (ignored).
// Shared by the alarm replay (oct10-alarm.ts) and the lanes replay (oct10-lanes.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const START = Date.UTC(2025, 9, 10, 18, 0); // Oct 10 2025 18:00 UTC, before the first leg down
export const END = Date.UTC(2025, 9, 11, 0, 0);
// 1 / (2 x max leverage): https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining
export const MAINT: Record<string, number> = { BTC: 0.0125, ETH: 0.02, SOL: 0.025 };
// The replay grid both replays share.
export const ENTRY_STEP_SECS = 300; // a new position every 5 minutes
export const MIN_LEFT_SECS = 60; // skip entries with under a minute of data left
export { WARMUP_SECS } from "../sdk/src/lanes.js"; // EWMA warm-up, shared with the lanes
export const HOLD_SECS = 6 * 3600; // the whole window: positions are held to the end of the data
const KLINE_LIMIT = 1000; // max rows per request

// [openTimeMs, open, high, low, close, ...]: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data
type Kline = [number, string, string, string, string, ...unknown[]];

/** Per-second low, high and close from START to END. */
export interface Klines {
  lo: number[];
  hi: number[];
  cl: number[];
}

export async function loadKlines(sym: string): Promise<Klines> {
  const cacheDir = new URL("./data/", import.meta.url);
  mkdirSync(cacheDir, { recursive: true });
  const cache = new URL(`${sym}_1s_oct10.json`, cacheDir);
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, "utf8"));
  const n = (END - START) / 1000;
  const lo = new Array(n).fill(NaN);
  const hi = new Array(n).fill(NaN);
  const cl = new Array(n).fill(NaN);
  for (let s = START; s < END; s += KLINE_LIMIT * 1000) {
    const url = `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1s&startTime=${s}&limit=${KLINE_LIMIT}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Binance klines ${sym} returned HTTP ${res.status}`);
    for (const k of (await res.json()) as Kline[]) {
      const i = (k[0] - START) / 1000;
      if (i >= 0 && i < n) {
        hi[i] = +k[2];
        lo[i] = +k[3];
        cl[i] = +k[4];
      }
    }
  }
  // No trade that second: carry the last close forward.
  for (let i = 0; i < n; i++)
    if (Number.isNaN(cl[i])) {
      cl[i] = cl[i - 1];
      lo[i] = cl[i];
      hi[i] = cl[i];
    }
  writeFileSync(cache, JSON.stringify({ lo, hi, cl }));
  return { lo, hi, cl };
}
