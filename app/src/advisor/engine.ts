// F-46, the Talos Advisor's deterministic step: rank open positions by liquidation risk and size a backup for each,
// with the math Talos already runs. No model, no I/O: the same input always gives the same ranking.
//   risk today : distance to liquidation against the alarm distance (volatility + floor, sdk/src/alarm.ts)
//   Oct 10     : the position replayed through its coin's worst hour of Oct 10 2025 (sim/oct10-stress.ts) with the
//                lanes engine (sdk/src/lanes.ts), its margin implied from the liquidation price as /check does
//                (sdk/src/replay.ts): no backup, then the smallest backup that survives, then backup + trims
//   backup     : that backup in USDC, the alarm and the caps the app would sign (app/src/solana/params.ts)
import { alarmDistance, distanceToLiq, floorFor, type Side } from "../../../sdk/src/alarm.js";
import { OCT10, TRIM_PCT, type Facts, type Verdict } from "../../../sdk/src/advice.js";
import { MAINT, runPosition, type Path } from "../../../sdk/src/lanes.js";
import { impliedMargin } from "../../../sdk/src/replay.js";
import { MIN_BACKUP_USDC } from "../onboard/copy.js";
import { APP_DEFAULTS, fromBaseUnits, fullBackupCaps, previewAlarm, toBaseUnits } from "../solana/params.js";

/** Backups tried, in multiples of the position's margin, smallest first. */
export const BACKUP_X = [0.5, 1, 2, 3];
/** Closer to liquidation than this many alarm distances is risky even if Oct 10 would not have liquidated it. */
export const RISKY_ALARMS = 3;

export interface Open {
  coin: string;
  side: Side;
  size: number; // coins, positive
  mark: number;
  liqPx: number;
}

/** sim/out/oct10-stress.json */
export interface Stress {
  unit: number;
  paths: Record<string, { start: string; move: number; c: number[]; x: number[] }>;
}

/** The coin's worst Oct 10 hour for this side, scaled so it opens at `mark`. */
export function stressPath(stress: Stress, coin: string, side: Side, mark: number): Path | null {
  const p = stress.paths[`${coin}-${side}`];
  if (!p) return null;
  const s = side === "long" ? 1 : -1;
  const cl = p.c.map((v) => mark * (1 + v / stress.unit));
  const extreme = p.c.map((v, i) => mark * (1 + (v - s * p.x[i]) / stress.unit));
  return side === "long" ? { lo: extreme, hi: cl, cl } : { lo: cl, hi: extreme, cl };
}

const round = (x: number, d = 1) => Number(x.toFixed(d));
/** Display precision, applied before any number reaches the panel or the model: prices to the cent, USDC to 0.5. */
export const price = (x: number) => Math.round(x * 100) / 100;
export const half = (x: number) => Math.round(x * 2) / 2;

/** The position as the lanes engine sees it, or null when the numbers cannot describe an open position. */
export function model(o: Open) {
  const mm = MAINT[o.coin];
  if (!mm || !(o.size > 0 && o.mark > 0 && o.liqPx > 0)) return null;
  if (o.side === "long" ? o.liqPx >= o.mark : o.liqPx <= o.mark) return null;
  const q = o.side === "long" ? o.size : -o.size;
  const m = impliedMargin(q, o.liqPx, mm, o.mark);
  return m > 0 ? { mm, q, m } : null;
}

/** A backup of `x` times the margin, in whole USDC, never under the keeper's minimum. */
export const backupFor = (m: number, x: number) => Math.max(MIN_BACKUP_USDC, Math.ceil(x * m));

/** The position through its coin's worst Oct 10 hour with a backup of `x` times its margin (0: none), and trims
 *  once the backup is spent when `trim`. Null when there is no replay for this market. */
export function replayAt(o: Open, stress: Stress, x: number, trim: boolean) {
  const p = model(o);
  const path = p && stressPath(stress, o.coin, o.side, o.mark);
  if (!p || !path) return null;
  const reserve = x > 0 ? backupFor(p.m, x) : 0;
  const lane = trim ? "talos" : x > 0 ? "rescueOnly" : "none";
  const r = runPosition(lane, path, 0, path.cl.length, {
    side: o.side,
    coin: o.coin,
    mm: p.mm,
    P0: o.mark,
    q: p.q,
    m: p.m,
    reserve,
  });
  return {
    liquidated: r.liquidated,
    backupUsdc: reserve,
    movePct: round(stress.paths[`${o.coin}-${o.side}`].move * 100),
  };
}

/** What the app would sign for a backup of `x` times the margin: the USDC, the alarm and the caps (display precision). */
export function sizeAt(o: Open, x: number) {
  const p = model(o);
  if (!p) return null;
  const backupUsdc = backupFor(p.m, x);
  const caps = fullBackupCaps(toBaseUnits(backupUsdc), toBaseUnits(APP_DEFAULTS.maxFeeUsdc));
  return {
    backupUsdc,
    alarmPrice: price(previewAlarm(o).alarmPrice),
    maxPerRescue: half(fromBaseUnits(caps.maxPerRescue)),
    maxPerHour: half(fromBaseUnits(caps.maxPerHour)),
  };
}

/** One position's facts (sdk/src/advice.ts), unranked. `sigma` is the coin's EWMA volatility per sqrt(second), 0 when
 *  unknown (the alarm then sits at the coin's floor). Null when the numbers cannot describe an open position. */
export function assess(o: Open, sigma: number, stress: Stress): Omit<Facts, "rank"> | null {
  const p = model(o);
  if (!p) return null;
  const d = distanceToLiq(o.side, o.mark, o.liqPx);
  const a = alarmDistance(sigma, floorFor(o.coin));

  let oct10: Facts["oct10"] = null;
  let backupX = BACKUP_X[BACKUP_X.length - 1];
  const bareRun = replayAt(o, stress, 0, false);
  if (bareRun) {
    const bare = bareRun.liquidated;
    const saved = BACKUP_X.find((k) => !replayAt(o, stress, k, false)!.liquidated);
    let verdict: Verdict = saved === undefined ? "lost" : bare ? "backup" : "survives";
    if (saved === undefined && !replayAt(o, stress, backupX, true)!.liquidated) verdict = "trims";
    backupX = saved ?? backupX;
    oct10 = {
      date: OCT10,
      movePct: bareRun.movePct,
      bare: bare ? "liquidated" : "survived",
      verdict,
      backupX,
      trimPct: TRIM_PCT,
    };
  }
  // A position that needs no backup in the replay gets no suggestion: 0 USDC and no caps.
  const risky = oct10?.bare === "liquidated" || d < RISKY_ALARMS * a;
  const size = sizeAt(o, backupX)!;
  return {
    id: `${o.coin}-${o.side}`,
    coin: o.coin,
    side: o.side,
    risky,
    leverage: round((o.size * o.mark) / p.m),
    mark: price(o.mark),
    liqPx: price(o.liqPx),
    distancePct: round(d * 100),
    alarmPct: round(a * 100),
    oct10,
    backupUsdc: risky ? size.backupUsdc : 0,
    alarmPrice: size.alarmPrice,
    maxPerRescue: risky ? size.maxPerRescue : 0,
    maxPerHour: risky ? size.maxPerHour : 0,
  };
}

/** Most at risk first: risky, then liquidated on Oct 10, then fewest alarm distances from liquidation, then higher
 *  leverage, then by name so ties never reorder. */
export function rank(open: Open[], sigma: Record<string, number>, stress: Stress): Facts[] {
  const key = (f: Omit<Facts, "rank">) => [
    f.risky ? 0 : 1,
    f.oct10?.bare === "liquidated" ? 0 : 1,
    f.distancePct / f.alarmPct,
    -f.leverage,
  ];
  return open
    .map((o) => assess(o, sigma[o.coin] ?? 0, stress))
    .filter((f) => f !== null)
    .sort((x, y) => {
      const [a, b] = [key(x), key(y)];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
      return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
    })
    .map((f, i) => ({ ...f, rank: i + 1 }));
}

/** The deterministic one-line evidence, always shown: the fallback when there is no checked prose. */
export function evidence(f: Facts): string {
  const near = `${f.distancePct}% from liquidation, ${f.alarmPct}% is the alarm distance today.`;
  const o = f.oct10;
  if (!o) return `${near} No Oct 10 replay for this market.`;
  const hour = `the worst hour of ${o.date} (a move of ${o.movePct}%)`;
  if (o.bare === "survived") return `${near} It would have survived ${hour} without a backup.`;
  const then = {
    survives: "",
    backup: `with a ${o.backupX}x backup it survives.`,
    trims: `a ${o.backupX}x backup plus ${o.trimPct}% trims keeps it open.`,
    lost: "no backup we tried keeps it open, even with trims.",
  }[o.verdict];
  return `${near} Through ${hour} it would have been liquidated; ${then}`;
}
