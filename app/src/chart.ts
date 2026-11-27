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

/** The mono tags both charts draw at true pixel size: the right-edge gutter they widen, one 12px JetBrains Mono
 * character with the body's tracking, a tag's height and its text's inset. */
export const TAG = { gutter: 88, ch: 7.4, h: 20, pad: 8 } as const;
/** A tag's width in px, sized to its text. */
export const tagWidth = (text: string, pad: number = TAG.pad) => Math.ceil(text.length * TAG.ch) + 2 * pad;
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

/** A time scale with a knee: `[tk, f]` puts time `tk` at fraction `f` of the range, linear on each side. The days view
 * keeps the night (up to `tk`) at about a sixth of the width instead of a sliver. No knee, or one outside the domain or
 * at f = 1, is the plain linear scale, so the camera can ease between the two. */
export function kneeScale(domain: Range, range: Range, knee?: Range): Axis {
  const [d0, d1] = domain;
  if (!knee || !(knee[0] > d0 && knee[0] < d1) || !(knee[1] > 0 && knee[1] < 1)) return scale(domain, range);
  const [tk, f] = knee;
  const rk = range[0] + f * (range[1] - range[0]);
  const a = scale([d0, tk], [range[0], rk]);
  const b = scale([tk, d1], [rk, range[1]]);
  return (v) => (v <= tk ? a(v) : b(v));
}

/** The closed areas where the line runs on one side of `level` (`side` 1 above, -1 below), each shut along the level:
 * the "you're up" band over the entry, the loss band under it. Crossings are interpolated. */
export function bandPath(points: Point[], level: number, side: 1 | -1, x: Axis, y: Axis): string {
  let d = "";
  let run: Point[] = [];
  const close = () => {
    if (run.length > 1) {
      const [a, b] = [run[0], run[run.length - 1]];
      d += `${linePath(run, x, y)}L${r1(x(b.t))} ${r1(y(level))}L${r1(x(a.t))} ${r1(y(level))}Z`;
    }
    run = [];
  };
  points.forEach((p, i) => {
    const inside = side * (p.price - level) > 0;
    const q = points[i - 1];
    if (q && inside !== side * (q.price - level) > 0 && p.price !== q.price) {
      const c = { t: q.t + ((level - q.price) / (p.price - q.price)) * (p.t - q.t), price: level };
      if (inside) run = [c];
      else {
        run.push(c);
        close();
      }
    }
    if (inside) run.push(p);
  });
  close();
  return d;
}

/** The part of a line from `t0` on, starting exactly at `t0`: a zoomed camera never piles earlier points on its edge. */
export function from(points: Point[], t0: number): Point[] {
  if (!points.length || points[0].t >= t0) return points;
  const rest = points.filter((p) => p.t > t0);
  return [{ t: t0, price: priceAt(points, t0) }, ...rest];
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

/** The y-domain a frame needs: the min and max of `prices` (everything drawn so far, the entry included by the
 * caller), with `head` (8%) of the span above and below, so the line fills the plot instead of hugging one edge. */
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
  // Nice steps at any magnitude (1, 2, 2.5, 5 x 10^k), so a BTC card gets as few rules as a SOL one.
  const mag = 10 ** Math.floor(Math.log10(span / max));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= max) ?? 10 * mag;
  const out: number[] = [];
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) out.push(Number((k * step).toPrecision(12)));
  return out;
}

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
/** "Oct 12": a UTC day, for the days view's time axis. */
export const dayLabel = (t: number) => DAY_FORMAT.format(new Date(t * 1000));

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
  const out: { t: number; label: string }[] = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step)
    out.push({ t, label: step >= DAY ? dayLabel(t) : clock(t).slice(0, 5) });
  return out;
}
