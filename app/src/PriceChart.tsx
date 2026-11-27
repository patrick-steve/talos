// The story's instrument: the price line over a fading area, the sliding liquidation line, the entry, the alarm, the
// backup path, cuts as blue ticks over a size bar, the end markers and up to three lanes labelled at their ends, drawn
// from chart.ts. `now` (or `progress`, 0..1) reveals it left to right; `xDomain` / `yDomain` / `knee` let the story's
// camera zoom and refit between steps. With `axes` it draws as an instrument at true pixel size (the caller measures
// the box): a right-edge mono price axis with rules, a time axis, a live price tag on the line's head, the liq level
// tagged on the line (or pinned to the bottom edge once the backup moved it out of frame), the loss band under the
// entry and the "you're up" band over it. Labels are placed by one pass that keeps them off every line and apart from
// each other. With reduced motion it always shows the end frame and nothing eases.
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import {
  bandPath,
  between,
  chartLabel,
  chartLanes,
  clock,
  dayLabel,
  extent,
  from as trimFrom,
  kneeScale,
  linePath,
  MARK,
  outcome,
  priceAt,
  priceTicks,
  reveal,
  scale,
  stepPath,
  TAG,
  tagWidth,
  timeTicks,
  type End,
  type Lane,
  type Marks,
  type Point,
} from "./chart";
import { GLYPH, GLYPH_BOX } from "./gauge";
import { lerp, tokenEase, tokenMs } from "./motion";
import { SHRINK_FRACTION } from "../../sdk/src/lanes.js";

/** What a cut leaves of the position: the size bar steps by this factor, as the sim does. */
const KEEP = 1 - SHRINK_FRACTION;

const REDUCED = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => {
  const m = matchMedia(REDUCED);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useReducedMotion = () =>
  useSyncExternalStore(
    subscribe,
    () => matchMedia(REDUCED).matches,
    () => false,
  );

const PAD = 16; // room for markers at the plot's edges, in viewBox units
const PRICE_PAD = 6; // dollars above and below the data, when the caller gives no y-domain
const GUTTER = TAG.gutter; // the right-edge price axis, in px (axes only); NARROW under 480px of chart. Widens to fit a tag.
const NARROW = 72;
const INSET = 20; // the plot ends this far left of the price axis, so end marks never sit on it or on a tag
const TIME_AXIS = 26;
const SIZE_BAR = 26; // the size bar under the plot when the chart has cuts
const SIZE_GAP = 24; // between the plot and the size bar: the bar's caption sits here, clear of the cut ticks
/** One mono character at 12px: JetBrains Mono advances 0.6em, plus the body's 0.01em tracking. A fixed-advance font,
 * so a label's width is its length times this, with no measuring pass. */
const CH = TAG.ch;
const TAG_H = TAG.h;
const TAG_PAD = TAG.pad; // a tag's text sits this far inside its rect on each side (NARROW_PAD on phones)
const NARROW_PAD = 5;
const LABEL_GAP = 14; // labels on the plot keep at least this much apart vertically, and clear of every line

type Range = [number, number];
type Props = {
  width: number;
  height: number;
  points: Point[];
  marks: Marks;
  lanes?: Lane[];
  progress?: number;
  /** Chart time drawn up to; overrides `progress`. */
  now?: number;
  xDomain?: Range;
  yDomain?: Range;
  /** Time `knee[0]` sits at fraction `knee[1]` of the width (the days view keeps the night readable). */
  knee?: Range;
  /** Draw the instrument: price and time axes, tags, area, labels in px. */
  axes?: boolean;
  entry?: { price: number; label: string };
  /** A dimmed earlier run under the line (Scene 5), with where it ended. */
  ghost?: { points: Point[]; end: End; opacity: number };
  /** A blue playhead at `now` while the story rewinds. */
  playhead?: boolean;
  /** 0..1: the newest liq level (or lane step and size step) sliding in from the one before it. */
  glide?: number;
  /** The loss band under the entry starts here (the wick's first minute), not at the night's start. */
  lossFrom?: number;
  /** The band over the entry from `from` on: sand "if you were still in", green once you are. */
  upside?: { from: number; tone: "sand" | "open"; label?: string; labelOpacity?: number };
};

const money = (p: number) => `$${p.toFixed(2)}`;
/** Unclamped linear: a lane or level under the camera's floor leaves the plot, and the clip cuts it at the edge. */
const lin =
  ([d0, d1]: Range, [r0, r1]: Range) =>
  (v: number) =>
    d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
/** A line up to `now`. A step at exactly `now` is taken, so the frame that lands on a cut shows its new level. */
function cut(ps: Point[], now: number): Point[] {
  if (ps[ps.length - 1].t <= now) return ps;
  const kept = ps.filter((p) => p.t <= now);
  return kept.length && kept[kept.length - 1].t === now ? kept : [...kept, { t: now, price: priceAt(ps, now) }];
}
const after = (ps: Point[], from: number, to: number): Point[] => (from < to ? between(ps, from, to) : []);

/** The newest step of a step line eased from its old level to its new one (Talos's lane on a cut). */
function glideSteps(ps: Point[], k: number): Point[] {
  if (k >= 1) return ps;
  let i = ps.length - 1;
  while (i > 0 && !(ps[i].t === ps[i - 1].t && ps[i].price !== ps[i - 1].price)) i--;
  if (i <= 0) return ps;
  const [a, b] = [ps[i - 1].price, ps[i].price];
  return ps.map((p, j) => (j >= i ? { ...p, price: lerp(a, b, k) } : p));
}

/** Pushes tags apart vertically so none sits closer than `gap` to the next, inside [lo, hi]. */
function spread<T extends { y: number }>(items: T[], gap: number, lo: number, hi: number): T[] {
  const s = [...items].sort((a, b) => a.y - b.y).map((it) => ({ ...it, y: Math.min(hi, Math.max(lo, it.y)) }));
  for (let i = 1; i < s.length; i++) if (s[i].y - s[i - 1].y < gap) s[i].y = s[i - 1].y + gap;
  const over = s.length ? s[s.length - 1].y - hi : 0;
  if (over > 0) for (const it of s) it.y -= over;
  return s;
}

type Box = { x0: number; x1: number; y0: number; y1: number };
/** A 12px text's box at baseline `y`, anchored at its end or its start, `lines` of it 14px apart. */
const textBox = (x: number, y: number, w: number, end: boolean, lines = 1): Box => ({
  x0: end ? x - w : x,
  x1: end ? x : x + w,
  y0: y - 11,
  y1: y + 3 + (lines - 1) * 14,
});
const meet = (a: Box, b: Box, gap: number) =>
  a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

/** A label on the plot, placed: its text, where, and the lines it breaks into. */
type Label = {
  key: string;
  x: number;
  y: number;
  end: boolean;
  text: string;
  tone?: End["kind"];
  head?: string;
  two?: boolean;
  cls?: string;
};
/** Where a label may go: [x, baseline, anchored at its end, on two lines]. */
type Spot = [number, number, boolean, boolean?];

export function PriceChart(props: Props) {
  const { width, height, points, marks, lanes = [], progress = 1, axes = false } = props;
  const clip = useId();
  const svg = useRef<SVGSVGElement>(null);
  const reduced = useReducedMotion();
  const shown = reduced ? 1 : Math.min(1, Math.max(0, progress));
  const kept = chartLanes(lanes);
  const [t0, t1] = [points[0].t, points[points.length - 1].t];
  const now = reduced ? t1 : (props.now ?? t0 + shown * (t1 - t0));
  const view = reveal(now, points, marks, kept);
  const all = [...points, ...marks.liq, ...kept.flatMap((l) => l.points)];
  const d = extent(all, PRICE_PAD);
  const cuts = axes && marks.cuts !== undefined;
  const narrow = width < 480;
  const yd = props.yDomain ?? d.price;
  const dom = props.xDomain ?? d.t;

  // The liq line: only the levels reached, the newest sliding in from the one before.
  const glide = props.glide ?? 1;
  const reached = view.marks.liq;
  const levels = reached.map((p, i, a) =>
    i === a.length - 1 && i > 0 ? { ...p, price: lerp(a[i - 1].price, p.price, glide) } : p,
  );
  const end = view.marks.end;
  const hit = end?.kind === "liquidated" ? end : undefined;
  const lanesNow = view.lanes.map((l) => ({
    ...l,
    shown: glideSteps(cut(l.points, l.end ? Math.min(now, l.end.t) : now), axes && !l.end ? glide : 1),
  }));
  const talosLane = lanesNow.find((l) => l.id === "talos" && !l.end && l.shown.length > 0);
  const talosLevel = talosLane?.shown[talosLane.shown.length - 1].price;
  // A level under the camera's floor is out of frame: it leaves through the bottom edge and its tag is pinned there.
  const below = (p: number) => axes && p < yd[0];
  const liqNow = levels.length ? levels[levels.length - 1].price : undefined;
  const liqOff = reached.length > 1 && below(reached[reached.length - 1].price);
  const talosOff = talosLevel !== undefined && below(talosLevel);

  // Right-edge tags: the live price on the line's head, the liq level, and Talos's own liq level in act 2. Each rect
  // fits its text, and the gutter widens to the widest.
  const pad = narrow ? NARROW_PAD : TAG_PAD;
  const level = (p: number) => `liq ${narrow ? "" : "$"}${p.toFixed(1)}`;
  const line = view.points;
  const head = line[line.length - 1];
  const tagText = [
    ...(liqNow !== undefined && !liqOff ? [{ text: level(liqNow), k: hit ? "tag-hit" : "tag-liq", p: liqNow }] : []),
    ...(talosLevel !== undefined && !talosOff ? [{ text: level(talosLevel), k: "tag-act", p: talosLevel }] : []),
    { text: money(head.price), k: "tag-price", p: head.price },
  ];
  const tagW = (s: string) => tagWidth(s, pad);
  const gutter = Math.max(narrow ? NARROW : GUTTER, ...tagText.map((t) => tagW(t.text) + 6));
  const R = axes ? width - gutter : width - PAD;
  const B = height - (axes ? TIME_AXIS + (cuts ? SIZE_BAR + SIZE_GAP : 0) : PAD);
  const x = axes ? kneeScale(dom, [4, R - INSET], props.knee) : scale(d.t, [PAD, R]);
  const y = axes ? lin(yd, [B, PAD]) : scale(yd, [B, PAD]);
  /** In the instrument, a line starts at the camera's left edge; marks left of it are not drawn. */
  const trim = (ps: Point[]) => (axes && ps.length ? trimFrom(ps, dom[0]) : ps);
  const vis = (t: number) => !axes || t >= dom[0];
  const on = (ln: Point[], t: number) => ({ cx: x(t), cy: y(priceAt(ln, t)) });

  const before = hit ? cut(points, hit.t) : line;
  // After the cross the market goes on without you: a short break in the line, the X sitting in it.
  const breakT = hit ? (dom[1] - dom[0]) * (7 / Math.max(1, R)) : 0;
  const past = hit ? after(points, hit.t + breakT, now) : [];
  const ends = [
    ...view.lanes.flatMap((l) => (l.end ? [{ end: l.end, line: l.points }] : [])),
    ...(end ? [{ end, line: points }] : []),
  ].filter((e) => vis(e.end.t));
  const entry = props.entry?.price;

  // The liquidation lands with a short punch on the point; reduced motion skips it.
  const hitKey = hit ? hit.t : null;
  const was = useRef(hitKey);
  useEffect(() => {
    const el = svg.current;
    if (hitKey !== null && was.current === null && el && axes && !reduced && el.animate) {
      const p = on(points, hitKey);
      el.style.transformOrigin = `${p.cx}px ${p.cy}px`;
      el.animate([{ transform: "scale(1.035)" }, { transform: "scale(1)" }], {
        duration: tokenMs("--dur-impact", 420),
        easing: tokenEase("--ease-out", "cubic-bezier(0.25, 1, 0.5, 1)"),
      });
    }
    was.current = hitKey;
    // `on` and `points` follow hitKey; the punch fires only when the liquidation first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hitKey]);

  const tags = axes
    ? spread(
        tagText.map((t) => ({ ...t, y: y(t.p) })),
        TAG_H + 2,
        PAD,
        B,
      )
    : [];
  const nCuts = view.marks.cuts?.length ?? 0;

  // Every line drawn on the plot, in px, so a label can keep off all of them: the price, the lanes and the liq line.
  const polys: (readonly [number, number])[][] = axes
    ? [
        trim(line),
        ...lanesNow.map((l) => trim(l.shown)),
        trim([
          ...levels.flatMap((p, i) => (i ? [{ t: p.t, price: levels[i - 1].price }, p] : [p])),
          ...(levels.length ? [{ t: dom[1], price: levels[levels.length - 1].price }] : []),
        ]),
      ].map((ps) => ps.map((p) => [x(p.t), y(p.price)] as const))
    : [];
  const crosses = (box: Box) => {
    const b = { x0: box.x0 - 4, x1: box.x1 + 4, y0: box.y0 - 2, y1: box.y1 + 2 }; // a little air around the text
    for (const pl of polys)
      for (let i = 1; i < pl.length; i++) {
        const [[ax, ay], [bx, by]] = [pl[i - 1], pl[i]];
        if (Math.max(ax, bx) < b.x0 || Math.min(ax, bx) > b.x1 || Math.max(ay, by) < b.y0 || Math.min(ay, by) > b.y1)
          continue;
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / 3));
        for (let k = 0; k <= n; k++) {
          const [sx, sy] = [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n];
          if (sx >= b.x0 && sx <= b.x1 && sy >= b.y0 && sy <= b.y1) return true;
        }
      }
    return false;
  };
  // One placement pass: each label takes its first spot inside the plot that crosses no line and keeps LABEL_GAP from
  // the labels already placed; if none is free, the first spot that at least stays in the plot and off other labels.
  const taken: Box[] = [];
  const place = (w: number | [number, number], spots: Spot[]): Spot => {
    const box = ([sx, sy, e, two]: Spot) =>
      textBox(sx, sy, two && Array.isArray(w) ? w[1] : Array.isArray(w) ? w[0] : w, e, two ? 2 : 1);
    const inside = (b: Box) => b.x0 >= 2 && b.x1 <= R - 2 && b.y0 >= PAD - 10 && b.y1 <= B - 2;
    // Two 12px labels' boxes 4px apart: baselines at least LABEL_GAP + 4 apart when they share a column.
    const apart = (b: Box) => !taken.some((t) => meet(t, b, LABEL_GAP - 10));
    // Nothing fits as given (a narrow plot): the first spot, slid sideways until its text is inside the plot.
    const fit = (s: Spot): Spot => {
      const b = box(s);
      const dx = b.x0 < 2 ? 2 - b.x0 : b.x1 > R - 2 ? R - 2 - b.x1 : 0;
      return [s[0] + dx, s[1], s[2], s[3]];
    };
    const best =
      spots.find((s) => inside(box(s)) && apart(box(s)) && !crosses(box(s))) ??
      spots.find((s) => inside(box(s)) && apart(box(s))) ??
      spots.find((s) => inside(box(s))) ??
      fit(spots[0]);
    taken.push(box(best));
    return best;
  };

  const labels: Label[] = [];
  const entryText = props.entry ? `${props.entry.label} · ${money(props.entry.price)}` : "";
  const kneeOn = axes && props.knee && props.knee[1] < 0.98 && props.knee[0] > dom[0] && props.knee[0] < dom[1];
  const xl = kneeOn ? x(props.knee![0]) + 10 : 12;
  const up = props.upside;
  const upPath = axes && up && entry !== undefined ? bandPath(trim(after(points, up.from, now)), entry, 1, x, y) : "";
  const upTop = up ? y(Math.max(...after(points, up.from, Math.max(up.from + 1, now)).map((p) => p.price))) : PAD;
  // "+$62 if you were still in": by the line's head, on the side the line is not. On a narrow plot it breaks before
  // its caveat in brackets, onto a second line.
  const upLines = up?.label
    ? up.label.length * CH > R - INSET - 24 && up.label.includes(" (")
      ? [up.label.slice(0, up.label.indexOf(" (")), up.label.slice(up.label.indexOf(" (") + 1)]
      : [up.label]
    : [];

  let entrySpot: Spot | undefined;
  let upSpot: Spot | undefined;
  let edge: { x: number; y: number; end: boolean; text: string; cls: string } | undefined;
  if (axes) {
    // The open end first (the payoff), then the moved liq level's edge tag, the entry, the "+$62", then the lanes.
    if (end?.kind === "open" && vis(end.t)) {
      const { cx, cy } = on(points, end.t);
      const text = outcome(end);
      const w = text.length * CH;
      const g = MARK.end + 6;
      const s = place(w, [
        [cx - g, cy - MARK.end - 6, true],
        [cx - g, cy + MARK.end + 16, true],
        [cx + g, cy - MARK.end - 6, false],
        [cx + g, cy + MARK.end + 16, false],
        [cx - w / 2, cy - MARK.end - 8, false],
        [cx - w / 2, cy + MARK.end + 18, false],
      ]);
      labels.push({ key: "end", x: s[0], y: s[1], end: s[2], text, tone: "open" });
    }
    // The liq line the backup moved out of frame: a tag pinned to the bottom edge, counting down as the line glides.
    // Act 2's Talos lane the same, once its cuts take it under the camera's floor.
    const off =
      liqOff && liqNow !== undefined
        ? { text: `liq → $${liqNow.toFixed(1)} ↓`, cls: "edge-liq", at: levels[levels.length - 1].t }
        : talosOff && talosLevel !== undefined
          ? { text: `Talos liq $${talosLevel.toFixed(1)} ↓`, cls: "edge-act", at: now }
          : undefined;
    if (off) {
      const w = off.text.length * CH + 2 * TAG_PAD;
      const yb = B - TAG_H / 2 + 4 - 6;
      const s = place(w, [
        [R - INSET, yb, true],
        [Math.min(R - INSET, x(off.at) + w / 2), yb, true],
        [xl, yb, false],
      ]);
      edge = { x: s[0], y: s[1], end: s[2], text: off.text, cls: off.cls };
    }
    if (entry !== undefined) {
      const w = entryText.length * CH;
      entrySpot = place(w, [
        [R - INSET - 4, y(entry) - 8, true],
        [R - INSET - 4, y(entry) + 16, true],
        [xl, y(entry) - 8, false],
        [xl, y(entry) + 16, false],
      ]);
    }
    if (up?.label && upPath) {
      const w = Math.max(...upLines.map((s) => s.length)) * CH;
      const n = upLines.length;
      upSpot = place(
        [w, w],
        [
          [x(head.t) - 16, y(head.price) - 10 - (n - 1) * 14, true, n > 1],
          [x(head.t) - 16, y(head.price) + 22, true, n > 1],
          [R - INSET - 4, y(entry!) - 12 - (n - 1) * 14, true, n > 1],
        ],
      );
    }
    // Lanes: a dead lane's beside its cross, a live lane's at its head, a lane that died before the camera's left edge
    // points back to it. Under the floor, a lane's label stays on the bottom edge.
    for (const l of lanesNow) {
      if (l.id === "talos" && talosOff) continue; // its edge tag names it
      const last = l.shown[l.shown.length - 1];
      const text = l.end ? `${l.label}: ${outcome(l.end)}` : l.label;
      const w = text.length * CH;
      const headText = `${l.label}:`;
      const w2 = Math.max(headText.length, text.length - headText.length - 1) * CH;
      const base = { key: l.id, text, tone: l.end?.kind, head: headText };
      if (l.end && !vis(l.end.t)) {
        const s = place(w + 2 * CH, [
          [8, PAD + 12, false],
          [8, PAD + 28, false],
        ]);
        labels.push({ ...base, x: s[0], y: s[1], end: false, text: `← ${text}`, head: `← ${headText}` });
        continue;
      }
      const px = x(last.t);
      const ly = Math.min(y(last.price), B - 4);
      const g = l.end ? MARK.end + 6 : 10;
      const spots: Spot[] = l.end
        ? [
            [px - g, ly + 18, true],
            [px - g, ly - 10, true],
            [px + g, ly + 18, false],
            [px + g, ly - 10, false],
            [px - g, Math.min(ly + 18, B - 18), true, true],
            [px - g, ly - 24, true, true],
            [px + g, Math.min(ly + 18, B - 18), false, true],
            [px - w2 / 2, ly - 24 - MARK.end, false, true],
            [px - w2 / 2, Math.min(ly + 18 + MARK.end, B - 18), false, true],
          ]
        : [
            [px - g, ly + 16, true],
            [px - g, ly - 10, true],
            [px - g, ly + 30, true],
            [px - g, ly - 24, true],
          ];
      const s = place([w, w2], spots);
      labels.push({ ...base, x: s[0], y: s[1], end: s[2], two: !!s[3] && !!l.end });
    }
  }

  const ticks = axes ? priceTicks(yd, Math.max(3, Math.min(6, Math.floor((B - PAD) / 70)))) : [];
  const rawTimes = axes ? timeTicks(dom, Math.max(3, Math.floor((R - 4) / 120))) : [];
  // The days view names its first day at the left edge, where the night sits, and drops ticks too close to it.
  const times = kneeOn
    ? [
        { t: dom[0], label: dayLabel(dom[0]), anchor: "start" as const },
        ...rawTimes.filter((v) => x(v.t) - x(dom[0]) > 64).map((v) => ({ ...v, anchor: "middle" as const })),
      ]
    : rawTimes.map((v) => ({ ...v, anchor: "middle" as const }));
  const sizeY = scale([0, 1], [B + SIZE_GAP + SIZE_BAR, B + SIZE_GAP]);
  const sizeSteps = (view.marks.cuts ?? []).filter(vis);
  const size = [
    { t: dom[0], price: KEEP ** ((view.marks.cuts ?? []).length - sizeSteps.length) },
    ...sizeSteps.map((t, i, a) => {
      const n = (view.marks.cuts ?? []).length - a.length + i + 1;
      const lv = KEEP ** n;
      return { t, price: i === a.length - 1 ? lerp(KEEP ** (n - 1), lv, glide) : lv };
    }),
  ];
  const foot = cuts ? sizeY(0) : B; // the time ticks hang from the size bar when there is one

  // The area under the drawn price: sand fading to nothing at the plot's floor, so the line owns the plot.
  const drawnPrice = trim(before);
  const areaTop = drawnPrice.length ? Math.min(...drawnPrice.map((p) => y(p.price))) : PAD;
  const area =
    axes && drawnPrice.length > 1
      ? `${linePath(drawnPrice, x, y)}L${x(drawnPrice[drawnPrice.length - 1].t)} ${B}L${x(drawnPrice[0].t)} ${B}Z`
      : "";
  // The loss: red under the entry from the wick's first minute, through the cross and on while the price stays under.
  const loss =
    axes && hit && entry !== undefined ? bandPath(trim(after(points, props.lossFrom ?? t0, now)), entry, -1, x, y) : "";
  const backupHead =
    axes && marks.backup && now > marks.backup.from && now < marks.backup.to ? on(points, now) : undefined;
  // The days view samples daily closes: each one is a dot, so the sparse line reads as sampled.
  const closes = kneeOn ? line.filter((p) => p.t > props.knee![0] && vis(p.t)) : [];
  const clampEnd = (cy: number) => (axes ? Math.min(cy, B - MARK.end - 2) : cy);

  return (
    <figure className={`chart${axes ? " chart-instrument" : ""}`}>
      {!axes && (
        <div className="chart-head" aria-hidden="true">
          <span className="chart-liq">
            {marks.liq.length > 0 && `liq $${marks.liq.map((p) => p.price).join(" → $")}`}
          </span>
          <time className="clock">{clock(now)} UTC</time>
        </div>
      )}
      <svg
        ref={svg}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={chartLabel(view.points, view.marks, view.lanes)}
      >
        <defs>
          <clipPath id={clip}>
            <rect x="0" y="0" width={axes ? R : x(now) + MARK.end} height={axes ? B + 1 : height} />
          </clipPath>
          {axes && (
            <linearGradient id={`${clip}area`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={areaTop} y2={B}>
              <stop offset="0" style={{ stopColor: "var(--stroke-price)", stopOpacity: 0.1 }} />
              <stop offset="1" style={{ stopColor: "var(--stroke-price)", stopOpacity: 0 }} />
            </linearGradient>
          )}
          {up?.tone === "sand" && entry !== undefined && (
            <linearGradient id={`${clip}up`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={upTop} y2={y(entry)}>
              <stop offset="0" style={{ stopColor: "var(--text)", stopOpacity: 0.3 }} />
              <stop offset="1" style={{ stopColor: "var(--text)", stopOpacity: 0.04 }} />
            </linearGradient>
          )}
        </defs>
        {axes ? (
          <g className="axes" aria-hidden="true">
            {ticks.map((v) => (
              <g key={v} className="tick">
                <line className="rule" x1={4} x2={R} y1={y(v)} y2={y(v)} />
                <text x={R + 10} y={y(v) + 4} opacity={tags.some((t) => Math.abs(t.y - y(v)) < TAG_H) ? 0 : 1}>
                  {v % 1 ? v.toFixed(1) : v}
                </text>
              </g>
            ))}
            <line className={cuts ? "axis axis-floor" : "axis"} x1={4} x2={R} y1={B} y2={B} />
            {times.map((v) => (
              <g key={v.t} className="tick time">
                <line className="axis" x1={x(v.t)} x2={x(v.t)} y1={foot} y2={foot + 5} />
                <text x={x(v.t)} y={height - 6} textAnchor={v.anchor}>
                  {v.label}
                </text>
              </g>
            ))}
            {kneeOn && (
              // The axis changes pace here: the night before it, daily closes after. A break mark says so.
              <path
                className="axis knee"
                d={`M${x(props.knee![0]) - 5} ${B + 5}l4 -10M${x(props.knee![0]) + 1} ${B + 5}l4 -10`}
              />
            )}
            <line className="axis" x1={R} x2={R} y1={PAD} y2={B} />
          </g>
        ) : (
          <>
            {[0.25, 0.5, 0.75].map((f) => (
              <line key={f} className="rule" x1={PAD} x2={width - PAD} y1={height * f} y2={height * f} />
            ))}
            <line className="axis" x1={PAD} x2={width - PAD} y1={height - PAD} y2={height - PAD} />
          </>
        )}
        <g clipPath={`url(#${clip})`} fill="none">
          {area && <path className="area area-price" d={area} style={{ fill: `url(#${clip}area)` }} />}
          {loss && <path key={`loss${hit!.t}`} className="area area-hit" d={loss} />}
          {upPath && (
            <path
              className={`area area-up area-up-${up!.tone}`}
              d={upPath}
              style={up!.tone === "sand" ? { fill: `url(#${clip}up)` } : undefined}
            />
          )}
          {props.entry && axes && (
            <g className="entry">
              <line x1={4} x2={R} y1={y(props.entry.price)} y2={y(props.entry.price)} />
            </g>
          )}
          {props.ghost && props.ghost.opacity > 0.01 && (
            <g className="ghost" style={{ opacity: props.ghost.opacity }}>
              <path className="price" d={linePath(trim(props.ghost.points), x, y)} />
              {vis(props.ghost.end.t) && (
                <circle className="ghost-end" r={MARK.end} {...on(props.ghost.points, props.ghost.end.t)} />
              )}
            </g>
          )}
          {levels.length > 0 && (
            <path className={`liq${liqOff ? " liq-moved" : ""}`} d={stepPath(levels, x, y, axes ? dom[1] : t1)} />
          )}
          {hit && levels.length > 0 && (
            <path key={`hit${hit.t}`} className="liq liq-hit" d={stepPath(levels, x, y, axes ? hit.t : t1)} />
          )}
          {lanesNow.map((l) => (
            <path
              key={l.id}
              className={`lane lane-${l.id}`}
              style={{ strokeDasharray: l.dash }}
              d={linePath(axes ? trim(l.shown) : l.points, x, y)}
            />
          ))}
          <path className="price" d={linePath(axes ? trim(before) : points, x, y)} />
          {past.length > 1 && <path className="price price-past" d={linePath(trim(past), x, y)} />}
          {marks.backup && (
            <path
              className="backup"
              d={linePath(
                axes
                  ? trim(after(points, marks.backup.from, Math.min(now, marks.backup.to)))
                  : between(points, marks.backup.from, marks.backup.to),
                x,
                y,
              )}
            />
          )}
          {closes.map((p) => (
            <circle key={p.t} className="close-dot" r={3} cx={x(p.t)} cy={y(p.price)} />
          ))}
        </g>
        {cuts && (
          <g className="size-bar" aria-hidden="true">
            <path
              className="size"
              d={`${stepPath(size, x, sizeY, now)}L${x(now)} ${sizeY(0)}L${x(size[0].t)} ${sizeY(0)}Z`}
            />
            {sizeSteps.map((t) => (
              <line key={t} className="cut cut-tick" x1={x(t)} x2={x(t)} y1={sizeY(1) - 4} y2={sizeY(0)} />
            ))}
            <text x={R + 10} y={sizeY(0) - 6} className={nCuts ? "size-read on" : "size-read"}>
              {Math.round(KEEP ** nCuts * 100)}%
            </text>
            <text x={4} y={B + SIZE_GAP - 9} className="size-label">
              size{nCuts ? `, ${nCuts} cut${nCuts > 1 ? "s" : ""} of 25%` : ""}
            </text>
          </g>
        )}
        {view.marks.cuts?.filter(vis).map((t) => {
          const { cx, cy } = on(points, t);
          // A notch across the falling line: on a near-vertical crash a vertical tick would vanish into it.
          if (axes) return <line key={t} className="cut cut-tick" x1={cx - 10} x2={cx + 10} y1={cy} y2={cy} />;
          const at = `translate(${cx - MARK.cut / 2} ${cy - MARK.cutLift}) scale(${MARK.cut / GLYPH_BOX})`;
          return <path key={t} className="cut" d={GLYPH.cut} transform={at} />;
        })}
        {backupHead && (
          // The backup on its way: a blue pulse riding the line from the alarm to where it lands.
          <g className="backup-head" aria-hidden="true">
            <circle className="backup-halo" r={10} {...backupHead} />
            <circle r={5} {...backupHead} />
          </g>
        )}
        {axes && view.marks.backup && view.marks.backup.to <= now && vis(view.marks.backup.to) && (
          <g key={view.marks.backup.to}>
            <circle className="landed-pulse" r={MARK.dot + 1} {...on(points, view.marks.backup.to)} />
            <circle className="landed" r={MARK.dot + 1} {...on(points, view.marks.backup.to)} />
          </g>
        )}
        {view.marks.alarm !== undefined && vis(view.marks.alarm) && (
          <circle className="alarm" r={MARK.dot} {...on(points, view.marks.alarm)} />
        )}
        {axes && !hit && <circle className="head" r={4} cx={x(head.t)} cy={y(head.price)} />}
        {ends.map(({ end: e, line: l }) => {
          const { cx, cy: raw } = on(l, e.t);
          const cy = clampEnd(raw);
          const g = MARK.endGlyph;
          return (
            <g key={`${e.kind}${e.t}`} className={`end end-${e.kind}`}>
              {axes && <circle className="shock" r={MARK.end} cx={cx} cy={cy} />}
              {axes && e.kind === "liquidated" && <circle className="shock shock-2" r={MARK.end} cx={cx} cy={cy} />}
              <g className="end-mark" style={{ transformOrigin: `${cx}px ${cy}px` }}>
                <circle r={MARK.end} cx={cx} cy={cy} />
                <path
                  d={GLYPH[e.kind === "open" ? "saved" : "liquidated"]}
                  transform={`translate(${cx - g / 2} ${cy - g / 2}) scale(${g / GLYPH_BOX})`}
                />
              </g>
            </g>
          );
        })}
        {entrySpot && (
          // Over the lines, on its halo, wherever along the entry the price line is not.
          <text className="entry-label" x={entrySpot[0]} y={entrySpot[1]} textAnchor={entrySpot[2] ? "end" : "start"}>
            {entryText}
          </text>
        )}
        {upSpot && (
          <text
            className={`up-label up-label-${up!.tone}`}
            x={upSpot[0]}
            y={upSpot[1]}
            textAnchor={upSpot[2] ? "end" : "start"}
            style={{ opacity: up!.labelOpacity ?? 1 }}
          >
            {upLines.map((s, i) => (
              <tspan key={s} x={upSpot![0]} dy={i ? 14 : 0}>
                {s}
              </tspan>
            ))}
          </text>
        )}
        {labels.map((l) => (
          <text key={l.key} className="lane-label" x={l.x} y={l.y} textAnchor={l.end ? "end" : "start"}>
            {l.two && l.tone && l.head ? (
              <>
                <tspan>{l.head}</tspan>
                <tspan x={l.x} dy={14} className={`end-${l.tone}`}>
                  {l.text.slice(l.head.length + 1)}
                </tspan>
              </>
            ) : l.tone && l.head ? (
              <>
                {l.head} <tspan className={`end-${l.tone}`}>{l.text.slice(l.head.length + 1)}</tspan>
              </>
            ) : l.tone ? (
              <tspan className={`end-${l.tone}`}>{l.text}</tspan>
            ) : (
              l.text
            )}
          </text>
        ))}
        {edge && (
          // Pinned to the bottom edge: the line went this way, out of frame. A dashed blue rect, since Talos moved it.
          <g
            className={`tag edge-tag ${edge.cls}`}
            transform={`translate(${edge.end ? edge.x - edge.text.length * CH - 2 * TAG_PAD : edge.x} ${edge.y - 14})`}
          >
            <rect width={Math.ceil(edge.text.length * CH) + 2 * TAG_PAD} height={TAG_H} rx={3} />
            <text x={TAG_PAD} y={14}>
              {edge.text}
            </text>
          </g>
        )}
        {props.playhead && (
          <g className="playhead" aria-hidden="true">
            <line x1={x(now)} x2={x(now)} y1={PAD} y2={B} />
            <path d={`M${x(now) - 5} ${PAD - 1}h10l-5 7z`} />
          </g>
        )}
        {tags.map((t) => (
          <g key={t.k} className={`tag ${t.k}`} transform={`translate(${R + 4} ${t.y - TAG_H / 2})`}>
            <rect width={tagW(t.text)} height={TAG_H} rx={3} />
            <text x={pad} y={14}>
              {t.text}
            </text>
          </g>
        ))}
      </svg>
      {kept.length > 0 && !axes && (
        <ul className="chart-legend" aria-hidden="true">
          {view.lanes.map((l) => (
            <li key={l.id}>
              <svg viewBox="0 0 32 8" className="dash-sample">
                <line x1="0" x2="32" y1="4" y2="4" style={{ strokeDasharray: l.dash }} />
              </svg>
              {l.label}
              {l.end && <span className={`lane-end end-${l.end.kind}`}>{outcome(l.end)}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="sr-status" aria-live="polite">
        {view.latest ? outcome(view.latest) : ""}
      </p>
    </figure>
  );
}
