// The address check's engine: an address's real liquidations from its Hyperliquid fills, the 1 s price path around
// each, and both Talos moves replayed on it (backup only; backup then cuts). Pure: the callers fetch (docs/address-check.md).
import type { Side } from "./alarm.js";
import {
  CCTP_FAST_FEE,
  FORWARD_FEE_USDC,
  RESERVE_X,
  WARMUP_SECS,
  runPosition,
  type LaneResult,
  type Path,
} from "./lanes.js";

// userFillsByTime limits: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
export const FILLS_PER_PAGE = 2000;
export const MAX_FILLS = 10000;
// Binance klines, 1,000 rows at most: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data
export const KLINES_PER_PAGE = 1000;
export const WINDOW_DAYS = 90; // how far back the check looks
export const MAX_LIQUIDATIONS = 10; // newest first; the rest are counted, not replayed
export const HORIZON_SECS = 3600; // replay from an hour before each liquidation to an hour after
export const MAX_BASIS = 0.02; // spot further than this from the venue's mark: couldn't check
export const GROUP_SECS = 60; // liquidation fills of one coin this close together are one liquidation
export const MAX_GAP_SECS = 60; // a minute without a spot trade: couldn't check
const CROSS_GRACE_SECS = 60;
const CHART_POINTS = 150;
const CHART_BEFORE_SECS = 900; // the card's chart opens 15 min before the alarm
const CHART_AFTER_SECS = 600; // and closes 10 min after the last event

/** The fields of a userFillsByTime fill that the check reads. */
export interface Fill {
  coin: string;
  sz: string;
  time: number; // ms
  startPosition: string; // signed size before this fill
  tid: number;
  liquidation?: { liquidatedUser: string; markPx: string; method: string };
}

/** [openTimeMs, open, high, low, close, ...]: Binance's kline row. */
export type Kline = [number, string, string, string, string, ...unknown[]];

export interface Liquidation {
  coin: string;
  side: Side;
  q: number; // signed size when liquidated
  time: number; // ms, the first liquidation fill
  markPx: number;
  openedAt: number | null; // ms, when this position last opened from flat, if the fills reach back that far
}

export type Outcome = "saved" | "cut" | "tooFast" | "unknown";
export type Unchecked = "noPair" | "basis" | "gap" | "fetch" | "recent";
export type Point = { t: number; price: number }; // t in unix seconds, as app/src/chart.ts

export interface Checked {
  liq: Liquidation;
  outcome: Exclude<Outcome, "unknown">;
  fast?: "beforeLanding" | "outrun"; // too fast: before the backup landed, or faster than one cut a minute
  margin: number; // about: implied from the liquidation, see impliedMargin
  leverage: number; // about
  from: number; // unix seconds from here on: where the replay starts (an alarm here was already on)
  alarm: number | null;
  landed: number | null;
  liqAfter: number; // the liquidation price once the backup landed
  backupLiq: number | null; // when backup only was liquidated
  cutsLiq: number | null; // when backup + cuts was liquidated
  cuts: number[];
  kept: number; // backup + cuts: size left, 0..1
  points: Point[];
}
export type Replay = Checked | { liq: Liquidation; outcome: "unknown"; why: Unchecked };

/** Pages userFillsByTime forward from `start` (ms). Re-asks from the last fill's ms so a burst split across pages
 * is kept whole, dropping fills already seen. */
export async function pageFills(get: (startTime: number) => Promise<Fill[]>, start: number): Promise<Fill[]> {
  const seen = new Set<number>();
  const all: Fill[] = [];
  for (let t = start; ;) {
    const page = await get(t);
    const fresh = page.filter((f) => !seen.has(f.tid));
    for (const f of fresh) seen.add(f.tid);
    all.push(...fresh);
    if (page.length < FILLS_PER_PAGE || !fresh.length || all.length >= MAX_FILLS) return all;
    t = page[page.length - 1].time;
  }
}

/** Pages 1 s klines over [from, to) ms; the request carries endTime, so a short page is the last. */
export async function pageKlines(get: (startTime: number) => Promise<Kline[]>, from: number, to: number) {
  const all: Kline[] = [];
  for (let t = from; t < to;) {
    const rows = await get(t);
    all.push(...rows);
    if (rows.length < KLINES_PER_PAGE) break;
    t = rows[rows.length - 1][0] + 1000;
  }
  return all;
}

/** Maintenance rate per coin, 1 / (2 x max leverage): https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining */
export function maintenanceRates(meta: { universe: { name: string; maxLeverage: number }[] }) {
  return Object.fromEntries(meta.universe.map((u) => [u.name, 1 / (2 * u.maxLeverage)]));
}

const isSpot = (coin: string) => coin.startsWith("@") || coin.includes("/");

/** The address's own liquidations, newest first. A liquidator's fills carry someone else's `liquidatedUser`. */
export function liquidationsFromFills(fills: Fill[], user: string): Liquidation[] {
  const u = user.toLowerCase();
  const perp = fills.filter((f) => !isSpot(f.coin)).sort((a, b) => a.time - b.time);
  const open = new Map<string, { liq: Liquidation; last: number }>();
  const out: Liquidation[] = [];
  for (const f of perp) {
    if (f.liquidation?.liquidatedUser.toLowerCase() !== u) continue;
    const g = open.get(f.coin);
    if (g && f.time - g.last <= GROUP_SECS * 1000) {
      g.last = f.time; // a partial or split liquidation: the first fill holds the position's size
      continue;
    }
    const q = +f.startPosition;
    const opened = perp.filter(
      (o) => o.coin === f.coin && o.time < f.time && Math.sign(+o.startPosition) !== Math.sign(q),
    );
    const liq: Liquidation = {
      coin: f.coin,
      side: q > 0 ? "long" : "short",
      q,
      time: f.time,
      markPx: +f.liquidation.markPx,
      openedAt: opened.length ? opened[opened.length - 1].time : null,
    };
    open.set(f.coin, { liq, last: f.time });
    out.push(liq);
  }
  return out.reverse();
}

/** Binance spot pair for a venue coin; `k` coins are priced per 1,000. Spot and builder-dex coins have none. */
export function binanceSymbol(coin: string): { symbol: string; mult: number } | null {
  if (isSpot(coin) || coin.includes(":")) return null;
  const k = /^k([A-Z0-9]+)$/.exec(coin);
  return k ? { symbol: `${k[1]}USDT`, mult: 1000 } : { symbol: `${coin}USDT`, mult: 1 };
}

/** The seconds a liquidation's replay needs, warm-up included: [from, to) in unix seconds. */
export function pathWindow(liq: Liquidation) {
  const at = Math.floor(liq.time / 1000);
  return { from: at - HORIZON_SECS - WARMUP_SECS, to: at + HORIZON_SECS };
}

/** Per-second lo/hi/close over [from, to) unix seconds. A second without trades carries the last close, as
 * sim/klines.ts does; more than MAX_GAP_SECS without one is null. The path ends at the last trade. */
export function pathFromKlines(rows: Kline[], from: number, to: number): Path | null {
  const n = to - from;
  const [lo, hi, cl] = [0, 0, 0].map(() => new Array<number>(n).fill(NaN));
  for (const k of rows) {
    const i = Math.floor(k[0] / 1000) - from;
    if (i < 0 || i >= n) continue;
    [hi[i], lo[i], cl[i]] = [+k[2], +k[3], +k[4]];
  }
  let end = n;
  while (end > 0 && Number.isNaN(cl[end - 1])) end--;
  const first = cl.findIndex((c) => !Number.isNaN(c));
  if (first < 0 || first > MAX_GAP_SECS) return null;
  let gap = 0;
  for (let i = 0; i < end; i++) {
    if (!Number.isNaN(cl[i])) {
      gap = 0;
      continue;
    }
    if (++gap > MAX_GAP_SECS) return null;
    cl[i] = i ? cl[i - 1] : cl[first];
    lo[i] = hi[i] = cl[i];
  }
  return { lo: lo.slice(0, end), hi: hi.slice(0, end), cl: cl.slice(0, end) };
}

/**
 * Equity at price P is m + q (P - P0); at the liquidation it equals maintenance |q| Pliq mm. So the margin at P0 is
 * |q| Pliq mm + q (P0 - Pliq), with no entry price needed. It assumes the size held and no margin was added.
 */
export const impliedMargin = (q: number, Pliq: number, mm: number, P0: number) =>
  Math.abs(q) * Pliq * mm + q * (P0 - Pliq);

/** Keeps each bucket's adverse extreme, so a wick that liquidated stays on the chart. */
export function chartPoints(p: Path, start: number, from: number, to: number, side: Side): Point[] {
  const step = Math.max(1, Math.ceil((to - from) / CHART_POINTS));
  const px = side === "long" ? p.lo : p.hi;
  const pick = side === "long" ? Math.min : Math.max;
  const out: Point[] = [];
  for (let i = from; i < to; i += step) {
    const b = px.slice(i, Math.min(to, i + step));
    const j = i + b.indexOf(pick(...b));
    out.push({ t: start + j, price: px[j] });
  }
  return out;
}

const eventAt = (r: LaneResult, kind: string) => r.events.find((e) => e.kind === kind)?.t;

/**
 * Replays one liquidation twice on `raw` (the spot path from `pathWindow().from`, unscaled): backup only, then backup
 * plus cuts. The path is scaled so its close at the liquidation second equals the venue's mark (removes the basis).
 */
export function replayLiquidation(liq: Liquidation, raw: Path | null, mm: number, mult = 1): Replay {
  const unknown = (why: Unchecked): Replay => ({ liq, outcome: "unknown", why });
  const start = pathWindow(liq).from;
  const at = Math.floor(liq.time / 1000) - start;
  if (!(mm > 0)) return unknown("noPair");
  // "Saved" means surviving the whole horizon, so a path that stops short of it can't be checked.
  if (!raw || raw.cl.length < at + HORIZON_SECS) return unknown("gap");
  const k = liq.markPx / raw.cl[at];
  if (!(Math.abs(k / mult - 1) <= MAX_BASIS)) return unknown("basis");
  const scaled = (a: number[]) => a.map((x) => x * k);
  const p: Path = { lo: scaled(raw.lo), hi: scaled(raw.hi), cl: scaled(raw.cl) };
  if (![p.lo, p.hi, p.cl].every((a) => a.every(Number.isFinite))) return unknown("gap");

  const s = liq.side === "long" ? 1 : -1;
  const Pliq = liq.markPx;
  let from = WARMUP_SECS;
  if (liq.openedAt !== null) from = Math.max(from, Math.floor(liq.openedAt / 1000) - start);
  // A close past Pliq earlier than the final minute means the account held more margin or less size then: start
  // after it. Inside the final minute spot and mark can disagree for a second, so the lane decides there.
  const under = (i: number) => s * (p.cl[i] - Pliq) <= 0;
  for (let i = at - CROSS_GRACE_SECS; i >= from; i--)
    if (under(i)) {
      from = i + 1;
      break;
    }

  const P0 = p.cl[from];
  const m = impliedMargin(liq.q, Pliq, mm, P0);
  const pos = { side: liq.side, coin: liq.coin, mm, P0, q: liq.q, m, reserve: RESERVE_X * m };
  const to = at + HORIZON_SECS;
  const backup = runPosition("rescueOnly", p, from, to, pos, true);
  const cuts = runPosition("talos", p, from, to, pos, true);
  const abs = (t: number | null | undefined) => (t === null || t === undefined ? null : start + t);
  const alarm = eventAt(backup, "alarm_rescue_sent");
  const landed = eventAt(backup, "rescue_landed");
  const outcome = !backup.liquidated ? "saved" : !cuts.liquidated ? "cut" : "tooFast";
  const mAfter = m + pos.reserve * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC;
  const last = Math.max(at, ...[...backup.events, ...cuts.events].map((e) => e.t));
  const c0 = Math.max(from, Math.min(alarm ?? at, at) - CHART_BEFORE_SECS);
  return {
    liq,
    outcome,
    fast: outcome !== "tooFast" ? undefined : landed === undefined ? "beforeLanding" : "outrun",
    margin: m,
    leverage: (Math.abs(liq.q) * P0) / m,
    from: start + from,
    alarm: abs(alarm),
    landed: abs(landed),
    liqAfter: (liq.q * P0 - mAfter) / (liq.q * (1 - s * mm)),
    backupLiq: abs(backup.liqT),
    cutsLiq: abs(cuts.liqT),
    cuts: cuts.events.filter((e) => e.kind === "shrink_25").map((e) => start + e.t),
    kept: cuts.finalExposure,
    points: chartPoints(p, start, c0, Math.min(p.cl.length, last + CHART_AFTER_SECS), liq.side),
  };
}

export function summarize(rs: Replay[]) {
  const n = (o: Outcome) => rs.filter((r) => r.outcome === o).length;
  const cut = rs.filter((r): r is Checked => r.outcome === "cut");
  return {
    found: rs.length,
    checked: rs.length - n("unknown"),
    saved: n("saved"),
    cut: cut.length,
    tooFast: n("tooFast"),
    unknown: n("unknown"),
    avgKept: cut.length ? cut.reduce((a, r) => a + r.kept, 0) / cut.length : null,
  };
}
export type Summary = ReturnType<typeof summarize>;
