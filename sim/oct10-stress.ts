// F-46: the advisor's stress paths. For each coin and side, the hour of Oct 10 2025 with the largest adverse move
// (a long: close to the lowest low after it; a short: to the highest high), as 1 s closes and adverse extremes.
// The advisor replays a trader's open position through it with the lanes engine (app/src/advisor/engine.ts).
//   npx tsx sim/oct10-stress.ts   -> sim/out/oct10-stress.json
// Encoding, to keep the browser chunk small: c[i] = round(1e5 * (close[i] / close[0] - 1)), and x[i] the adverse
// extreme's distance past that close in the same units (>= 0), so lo = cl - x for a long and hi = cl + x for a short.
import { mkdirSync, writeFileSync } from "node:fs";
import { HORIZON_SECS } from "../sdk/src/replay.js";
import { START, loadKlines } from "./klines.js";

const UNIT = 1e5;
const out: Record<string, unknown> = {};
for (const coin of ["SOL", "BTC", "ETH"]) {
  const k = await loadKlines(`${coin}USDT`);
  for (const side of ["long", "short"] as const) {
    const s = side === "long" ? 1 : -1;
    const adverse = side === "long" ? k.lo : k.hi;
    let best = { t: 0, move: -Infinity };
    for (let t = 0; t + HORIZON_SECS <= k.cl.length; t++) {
      let worst = 0;
      for (let i = t; i < t + HORIZON_SECS; i++) worst = Math.max(worst, (s * (k.cl[t] - adverse[i])) / k.cl[t]);
      if (worst > best.move) best = { t, move: worst };
    }
    const c0 = k.cl[best.t];
    const c: number[] = [];
    const x: number[] = [];
    for (let i = best.t; i < best.t + HORIZON_SECS; i++) {
      const ci = Math.round(UNIT * (k.cl[i] / c0 - 1));
      c.push(ci);
      x.push(Math.max(0, Math.round((UNIT * s * (k.cl[i] - adverse[i])) / c0)));
    }
    out[`${coin}-${side}`] = {
      start: new Date(START + best.t * 1000).toISOString(),
      move: +best.move.toFixed(4),
      c,
      x,
    };
    console.log(
      `${coin} ${side}: worst hour from ${new Date(START + best.t * 1000).toISOString()}, ${(best.move * 100).toFixed(1)}%`,
    );
  }
}
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
writeFileSync(new URL("./out/oct10-stress.json", import.meta.url), JSON.stringify({ unit: UNIT, paths: out }));
