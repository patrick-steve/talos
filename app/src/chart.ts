// Pure geometry for <PriceChart/>: scales, SVG paths, the mono clock and the aria label. No DOM, so the unit tests
// load it as is.

/** `t` is unix seconds. */
export type Point = { t: number; price: number };
export type End = { t: number; kind: "liquidated" | "open"; note?: string };
/** `liq` is a step line, so the liquidation price can slide (e.g. $181 -> $141 when the backup lands). */
export type Marks = { liq: Point[]; alarm?: number; backup?: { from: number; to: number }; cuts?: number[]; end?: End };
/** A lane's `points` are its own liquidation line; its end marker sits on that line at `end.t`. */
export type Lane = { id: "none" | "parked" | "talos"; label: string; points: Point[]; end?: End };

/** The story compares at most three lanes: no backup, parked margin, Talos. */
export const MAX_LANES = 3;
/** Marker sizes in viewBox units. `dot` and `end` are radii (the alarm dot, the end disc); `endGlyph` is the glyph
 * drawn inside the end disc; `cut` is the scissors' size, lifted `cutLift` above the line so they never cover it. */
export const MARK = { dot: 6, end: 11, endGlyph: 18, cut: 20, cutLift: 36 } as const;

type Range = [number, number];

/** Linear and clamped; a zero span maps to the middle, so one point never divides by zero. */
export function scale([d0, d1]: Range, [r0, r1]: Range): (v: number) => number {
  return (v) => (d1 === d0 ? (r0 + r1) / 2 : r0 + Math.min(1, Math.max(0, (v - d0) / (d1 - d0))) * (r1 - r0));
}

export function extent(points: Point[], pad = 0): { t: Range; price: Range } {
  const ts = points.map((p) => p.t);
  const ps = points.map((p) => p.price);
  return { t: [Math.min(...ts), Math.max(...ts)], price: [Math.min(...ps) - pad, Math.max(...ps) + pad] };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
type Axis = (v: number) => number;

export function linePath(points: Point[], x: Axis, y: Axis): string {
  return points.map((p, i) => `${i ? "L" : "M"}${r1(x(p.t))} ${r1(y(p.price))}`).join("");
}

/** Holds each level until the next point's time, then steps straight down or up, and runs on to `tEnd`. */
export function stepPath(points: Point[], x: Axis, y: Axis, tEnd: number): string {
  const held = points.flatMap((p, i) => (i ? [{ t: p.t, price: points[i - 1].price }, p] : [p]));
  return linePath([...held, { t: tEnd, price: points[points.length - 1].price }], x, y);
}

/** The price at `t`, linear between points and held flat outside them. */
export function priceAt(points: Point[], t: number): number {
  const i = points.findIndex((p) => p.t >= t);
  if (i <= 0) return points[i === 0 ? 0 : points.length - 1].price;
  const [a, b] = [points[i - 1], points[i]];
  return a.price + ((t - a.t) / (b.t - a.t)) * (b.price - a.price);
}

/** The part of the line between `from` and `to`, with interpolated ends: the blue backup path. */
export function between(points: Point[], from: number, to: number): Point[] {
  const inner = points.filter((p) => p.t > from && p.t < to);
  return [{ t: from, price: priceAt(points, from) }, ...inner, { t: to, price: priceAt(points, to) }];
}

/** "21:12:41", in UTC by default; pass the visitor's IANA zone to show their own time. */
export function clock(t: number, timeZone = "UTC"): string {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return f.format(new Date(t * 1000));
}

/** Keeps the first three lanes, each with its own dash token; an id twice would draw two lanes alike. */
export function chartLanes(lanes: Lane[]): (Lane & { dash: string })[] {
  const kept = lanes.slice(0, MAX_LANES);
  const ids = new Set(kept.map((l) => l.id));
  if (ids.size !== kept.length) throw new Error("chartLanes: duplicate lane id");
  return kept.map((l) => ({ ...l, dash: `var(--dash-lane-${l.id})` }));
}

const usd = (p: number) => `$${Number.isInteger(p) ? p : p.toFixed(2)}`;

export function outcome(end: End): string {
  return end.kind === "open" ? `still open${end.note ? `, ${end.note}` : ""}` : `liquidated ${clock(end.t)}`;
}

/** What the chart shows at time `now`: the price so far, only the marks and lane ends already reached, and the latest
 * of those ends (for the live region), so nothing tells an outcome before it is drawn. */
export function reveal<L extends Lane>(now: number, points: Point[], marks: Marks, lanes: L[] = []) {
  const seen = (t: number) => t <= now;
  const ended = (e?: End) => (e && seen(e.t) ? e : undefined);
  const ends = [...lanes.map((l) => l.end), marks.end].map(ended).filter((e) => e !== undefined);
  return {
    latest: ends.reduce<End | undefined>((a, e) => (!a || e.t >= a.t ? e : a), undefined),
    points: [...points.filter((p) => p.t < now), { t: now, price: priceAt(points, now) }],
    marks: {
      ...marks,
      liq: marks.liq.filter((p) => seen(p.t)),
      alarm: marks.alarm !== undefined && seen(marks.alarm) ? marks.alarm : undefined,
      cuts: marks.cuts?.filter(seen),
      end: ended(marks.end),
    },
    lanes: lanes.map((l) => ({ ...l, end: ended(l.end) })),
  };
}

/** The chart's aria label: the price move, the liquidation line, the alarm and how it ended. */
export function chartLabel(points: Point[], marks: Marks, lanes: Lane[] = []): string {
  const [first, last] = [points[0], points[points.length - 1]];
  const parts = [
    `Price ${usd(first.price)} to ${usd(last.price)}, ${clock(first.t).slice(0, 5)} to ${clock(last.t).slice(0, 5)} UTC`,
  ];
  const liq = marks.liq.map((p) => usd(p.price));
  if (liq.length) parts.push(`liquidation line ${liq.length > 1 ? `${liq[0]} to ${liq[liq.length - 1]}` : liq[0]}`);
  if (marks.alarm !== undefined) parts.push(`alarm ${clock(marks.alarm)}`);
  const n = marks.cuts?.length ?? 0;
  if (n) parts.push(`${n} cut${n > 1 ? "s" : ""} of 25%`);
  for (const l of lanes) if (l.end) parts.push(`${l.label}: ${outcome(l.end)}`);
  if (marks.end) parts.push(outcome(marks.end));
  return parts.join("; ");
}

/** The y-domain a frame needs: everything drawn so far plus `extra` prices (the entry), with `head` (8%) of the span
 * above and below, so the line fills the plot instead of hugging one edge. */
export function fitY(prices: number[], head = 0.08): Range {
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const pad = Math.max((hi - lo) * head, 0.5);
  return [lo - pad, hi + pad];
}

/** Round price levels inside [lo, hi] for the right-edge axis, at most `max` of them. */
export function priceTicks([lo, hi]: Range, max = 5): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [];
  const steps = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100];
  const step = steps.find((s) => span / s <= max) ?? steps[steps.length - 1];
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;

/** Round UTC times inside [t0, t1] for the time axis, at most `max`: minutes for a night, midnights for days. */
export function timeTicks([t0, t1]: Range, max = 5): { t: number; label: string }[] {
  const span = t1 - t0;
  if (!(span > 0)) return [];
  const steps = [
    MIN,
    2 * MIN,
    5 * MIN,
    10 * MIN,
    15 * MIN,
    30 * MIN,
    HOUR,
    2 * HOUR,
    3 * HOUR,
    6 * HOUR,
    12 * HOUR,
    DAY,
  ];
  const step = steps.find((s) => span / s <= max) ?? DAY;
  const day = (t: number) =>
    new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(t * 1000));
  const out: { t: number; label: string }[] = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step)
    out.push({ t, label: step >= DAY ? day(t) : clock(t).slice(0, 5) });
  return out;
}
