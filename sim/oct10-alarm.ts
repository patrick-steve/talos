// B-21: replay the Oct 10, 2025 crash second by second through the SDK's alarm code.
// For positions opened every 5 minutes before and during the crash, at 10x and 20x, long and short:
// when does the alarm fire, and how long before the position would be liquidated?
//   npx tsx sim/oct10-alarm.ts [SOLUSDT|BTCUSDT|ETHUSDT]
import { EwmaVol, TAU_FAST_SECS, decide, type Side } from "../sdk/src/alarm.js";
import { MAINT, loadKlines } from "./klines.js";

const SYM = process.argv[2] ?? "SOLUSDT";
const COIN = SYM.replace("USDT", "");
const ENTRY_STEP_SECS = 300; // a new position every 5 minutes
const WARMUP_SECS = 3600; // EWMA warm-up on the preceding hour where we have it
const HOLD_SECS = 6 * 3600; // the whole window: positions are held to the end of the data
const MIN_LEFT_SECS = 60; // skip entries with under a minute of data left
const NEEDED_SECS = TAU_FAST_SECS + 2; // fast CCTP p90 plus about 2 s to post the Pyth price

const { lo, hi, cl } = await loadKlines(SYM);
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
