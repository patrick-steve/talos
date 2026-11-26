// B-21: replay the Oct 10, 2025 crash second by second through the SDK's alarm code.
// For positions opened every 5 minutes before and during the crash, at 10x and 20x, long and short:
// when does the alarm fire, and how long before the position would be liquidated?
//   npx tsx sim/oct10-alarm.ts [SOLUSDT|BTCUSDT|ETHUSDT]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { EwmaVol, TAU_FAST_SECS, decide, type Side } from "../sdk/src/alarm.js";

const SYM = process.argv[2] ?? "SOLUSDT";
const COIN = SYM.replace("USDT", "");
// 1 / (2 x max leverage): https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining
const MAINT: Record<string, number> = { BTC: 0.0125, ETH: 0.02, SOL: 0.025 };
const START = Date.UTC(2025, 9, 10, 18, 0); // Oct 10 2025 18:00 UTC, before the first leg down
const END = Date.UTC(2025, 9, 11, 0, 0);
const ENTRY_STEP_SECS = 300; // a new position every 5 minutes
const WARMUP_SECS = 3600; // EWMA warm-up on the preceding hour where we have it
const HOLD_SECS = 6 * 3600; // the whole window: positions are held to the end of the data
const MIN_LEFT_SECS = 60; // skip entries with under a minute of data left
const NEEDED_SECS = TAU_FAST_SECS + 2; // fast CCTP p90 plus about 2 s to post the Pyth price
const KLINE_LIMIT = 1000; // max rows per request

// [openTimeMs, open, high, low, close, ...]: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data
type Kline = [number, string, string, string, string, ...unknown[]];

const cacheDir = new URL("./data/", import.meta.url);
mkdirSync(cacheDir, { recursive: true });
const cache = new URL(`${SYM}_1s_oct10.json`, cacheDir);

async function load(): Promise<{ lo: number[]; hi: number[]; cl: number[] }> {
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, "utf8"));
  const n = (END - START) / 1000;
  const lo = new Array(n).fill(NaN);
  const hi = new Array(n).fill(NaN);
  const cl = new Array(n).fill(NaN);
  for (let s = START; s < END; s += KLINE_LIMIT * 1000) {
    const url = `https://api.binance.com/api/v3/klines?symbol=${SYM}&interval=1s&startTime=${s}&limit=${KLINE_LIMIT}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Binance klines ${SYM} returned HTTP ${res.status}`);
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

const { lo, hi, cl } = await load();
const mm = MAINT[COIN];
type Row = { side: Side; lev: number; entryIdx: number; liqIdx: number | null; alarmIdx: number | null };
const rows: Row[] = [];

for (const lev of [10, 20])
  for (const side of ["long", "short"] as Side[]) {
    for (let e = 0; e < cl.length - MIN_LEFT_SECS; e += ENTRY_STEP_SECS) {
      const entry = cl[e];
      const liqPx = side === "long" ? entry * (1 - 1 / lev + mm) : entry * (1 + 1 / lev - mm);
      const vol = new EwmaVol();
      for (let w = Math.max(0, e - WARMUP_SECS); w < e; w++) vol.update(cl[w], w * 1000);
      let alarmIdx: number | null = null;
      let liqIdx: number | null = null;
      for (let t = e; t < Math.min(cl.length, e + HOLD_SECS); t++) {
        vol.update(cl[t], t * 1000);
        // Liquidation on the intra-second extreme (worst case).
        const extreme = side === "long" ? lo[t] : hi[t];
        if ((side === "long" && extreme <= liqPx) || (side === "short" && extreme >= liqPx)) {
          liqIdx = t;
          break;
        }
        // The keeper only sees closes (marks), not intra-second extremes.
        if (alarmIdx === null && decide({ side, mark: cl[t], liqPx, sigma: vol.sigma, coin: COIN }).rescue)
          alarmIdx = t;
      }
      rows.push({ side, lev, entryIdx: e, liqIdx, alarmIdx });
    }
  }

const liquidated = rows.filter((r) => r.liqIdx !== null);
const lead = liquidated.map((r) => (r.alarmIdx === null ? -1 : r.liqIdx! - r.alarmIdx));
const tooLate = lead.filter((l) => l < NEEDED_SECS);
const sorted = lead.filter((l) => l >= 0).sort((a, b) => a - b);
const pct = (q: number) => sorted[Math.floor(q * (sorted.length - 1))] ?? NaN;

console.log(
  `${SYM}, Oct 10 2025 18:00-24:00 UTC: ${rows.length} positions, ${liquidated.length} would be liquidated without help`,
);
console.log(`alarm lead time before liquidation: min ${sorted[0]} s, p10 ${pct(0.1)} s, median ${pct(0.5)} s`);
console.log(`alarm fired with < ${NEEDED_SECS} s to spare (or never): ${tooLate.length} of ${liquidated.length}`);
for (const lev of [10, 20])
  for (const side of ["long", "short"]) {
    const g = liquidated.filter((r) => r.lev === lev && r.side === side);
    const late = g.filter((r) => r.alarmIdx === null || r.liqIdx! - r.alarmIdx < NEEDED_SECS).length;
    console.log(`  ${lev}x ${side.padEnd(5)}: ${g.length} liquidated, ${late} with too little warning`);
  }
process.exit(tooLate.length ? 1 : 0);
