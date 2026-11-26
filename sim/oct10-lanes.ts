// B-40: the Oct 10 2025 same-capital lanes replay (see sim/lanes.ts and docs/oct10-replay.md).
// Positions every 5 min, 10x/20x, long/short, SOL/BTC/ETH; prints the table and writes the chart data.
//   npx tsx sim/oct10-lanes.ts            -> sim/out/oct10-lanes.json
import { mkdirSync, writeFileSync } from "node:fs";
import type { Side } from "../sdk/src/alarm.js";
import { START, loadKlines } from "./klines.js";
import { LANES, LAND_SECS, NOTIONAL, RESERVE_X, runLane, type Lane, type LaneEvent, type LaneResult } from "./lanes.js";

const ENTRY_STEP_SECS = 300;
const MIN_LEFT_SECS = 60;
const PRE_LIQ_SECS = 1800; // chart series starts 30 min before the bare liquidation
const POST_EVENT_SECS = 600; // and ends 10 min after the last event

interface Featured {
  coin: string;
  lev: number;
  side: Side;
  entryTime: string;
  entryPrice: number;
  seriesStart: string;
  close: number[];
  low: number[];
  lanes: Record<Lane, Omit<LaneResult, "events"> & { events: (LaneEvent & { time: string })[] }>;
}
interface Row {
  coin: string;
  lev: number;
  side: Side;
  n: number;
  liquidated: Record<Lane, number>;
  shrunkButSurvived: number;
  avgExposureAfterShrink: number | null;
}
interface LanesOut {
  meta: { start: string; reserveX: number; landSecs: number; notional: number; note: string };
  summary: Row[];
  totals: Record<Lane, number> & { n: number };
  featured: Featured | null;
  featuredRescue: Featured | null;
}

const iso = (t: number) => new Date(START + t * 1000).toISOString();
const zero = (): Record<Lane, number> => ({ none: 0, static: 0, rescueOnly: 0, talos: 0 });
const out: LanesOut = {
  meta: {
    start: iso(0),
    reserveX: RESERVE_X,
    landSecs: LAND_SECS,
    notional: NOTIONAL,
    note: "Simulation on Binance 1 s spot data as a stand-in for the venue's marks; alarm floors were calibrated on this day (in-sample).",
  },
  summary: [],
  totals: { n: 0, ...zero() },
  featured: null,
  featuredRescue: null,
};

console.log("Oct 10 2025 18:00-24:00 UTC, entries every 5 min, same capital (3 x margin) in every lane");
console.log("coin lev side   | n  | no backup | static 3x | rescue only | rescue + shrink");
for (const coin of ["SOL", "BTC", "ETH"]) {
  const d = await loadKlines(`${coin}USDT`);
  for (const lev of [10, 20])
    for (const side of ["long", "short"] as Side[]) {
      const counts = zero();
      let n = 0;
      let shrunk = 0;
      let exposure = 0;
      for (let e = 0; e < d.cl.length - MIN_LEFT_SECS; e += ENTRY_STEP_SECS) {
        n++;
        for (const lane of LANES) {
          const r = runLane(lane, d, e, side, lev, coin);
          if (r.liquidated) counts[lane]++;
          if (lane === "talos" && !r.liquidated && r.shrinks > 0) {
            shrunk++;
            exposure += r.finalExposure;
          }
          if (lane !== "talos" || coin !== "SOL" || side !== "long" || r.liquidated || r.rescues === 0) continue;
          // Featured cases for the chart, first match of each:
          //   featured       : 20x, bare position liquidated, Talos survives (here by rescue + shrink)
          //   featuredRescue : 10x, bare position liquidated, the rescue alone saves it (no shrink)
          const want =
            !out.featured && lev === 20
              ? "featured"
              : !out.featuredRescue && lev === 10 && r.shrinks === 0
                ? "featuredRescue"
                : null;
          if (!want || !runLane("none", d, e, side, lev, coin).liquidated) continue;
          const rec = Object.fromEntries(LANES.map((l) => [l, runLane(l, d, e, side, lev, coin, true)])) as Record<
            Lane,
            LaneResult
          >;
          const tEnd = Math.min(
            d.cl.length,
            Math.max(...LANES.flatMap((l) => rec[l].events.map((v) => v.t))) + POST_EVENT_SECS,
          );
          const t0 = Math.max(e, rec.none.liqT! - PRE_LIQ_SECS);
          out[want] = {
            coin,
            lev,
            side,
            entryTime: iso(e),
            entryPrice: d.cl[e],
            seriesStart: iso(t0),
            close: d.cl.slice(t0, tEnd),
            low: d.lo.slice(t0, tEnd),
            lanes: Object.fromEntries(
              LANES.map((l) => [
                l,
                { ...rec[l], events: rec[l].events.map((v) => ({ ...v, t: v.t - t0, time: iso(v.t) })) },
              ]),
            ) as Featured["lanes"],
          };
        }
      }
      out.summary.push({
        coin,
        lev,
        side,
        n,
        liquidated: counts,
        shrunkButSurvived: shrunk,
        avgExposureAfterShrink: shrunk ? exposure / shrunk : null,
      });
      out.totals.n += n;
      for (const l of LANES) out.totals[l] += counts[l];
      const pct = (k: Lane) => `${((counts[k] / n) * 100).toFixed(0).padStart(3)}%`;
      const kept = shrunk
        ? `  (${shrunk} kept alive by shrinking, avg ${((exposure / shrunk) * 100).toFixed(0)}% size left)`
        : "";
      console.log(
        `${coin.padEnd(4)} ${String(lev).padStart(2)}x ${side.padEnd(5)} | ${String(n).padStart(2)} |   ${pct("none")}    |   ${pct("static")}    |    ${pct("rescueOnly")}     |   ${pct("talos")}${kept}`,
      );
    }
}
const t = out.totals;
console.log(
  `\nall: ${t.n} positions | liquidated: no backup ${t.none}, static 3x ${t.static}, rescue only ${t.rescueOnly}, rescue + shrink ${t.talos}`,
);
for (const k of ["featured", "featuredRescue"] as const) {
  const f = out[k];
  console.log(f ? `${k}: ${f.coin} ${f.lev}x ${f.side} opened ${f.entryTime}` : `no ${k} case found`);
}
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
writeFileSync(new URL("./out/oct10-lanes.json", import.meta.url), JSON.stringify(out));
