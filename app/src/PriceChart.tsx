// The story's instrument: the price line over a faint area, the sliding liquidation line, the entry, the alarm, the
// backup path, cuts as blue ticks over a size bar, the end markers and up to three lanes labelled at their ends, drawn
// from chart.ts. `now` (or `progress`, 0..1) reveals it left to right; `xDomain` / `yDomain` / `knee` let the story's
// camera zoom and refit between steps. With `axes` it draws as an instrument at true pixel size (the caller measures
// the box): a right-edge mono price axis with rules, a time axis, a live price tag on the line's head, the liq level
// tagged on the line, the loss band under the entry and the "you're up" band over it. With reduced motion it always
// shows the end frame and nothing eases.
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import {
  bandPath,
  between,
  chartLabel,
  chartLanes,
  clock,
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
  timeTicks,
  type End,
  type Lane,
  type Marks,
  type Point,
} from "./chart";
import { GLYPH, GLYPH_BOX } from "./gauge";
import { lerp } from "./motion";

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
const GUTTER = 88; // the right-edge price axis, in px (axes only); NARROW under 480px of chart
const NARROW = 76;
const INSET = 20; // the plot ends this far left of the price axis, so end marks never sit on it or on a tag
const TIME_AXIS = 26;
const SIZE_BAR = 26; // the size bar under the plot when the chart has cuts
const CH = 7.2; // one mono character at 12px (JetBrains Mono advances 0.6em), to place labels without measuring
const TAG_H = 20;
const LABEL_GAP = 14; // labels on the plot keep at least this much apart vertically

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
/** A line up to `now`. A step at exactly `now` is taken, so the frame that lands on a cut shows its new level. */
function cut(ps: Point[], now: number): Point[] {
  if (ps[ps.length - 1].t <= now) return ps;
  const kept = ps.filter((p) => p.t <= now);
  return kept.length && kept[kept.length - 1].t === now ? kept : [...kept, { t: now, price: priceAt(ps, now) }];
}
const after = (ps: Point[], from: number, to: number): Point[] => (from < to ? between(ps, from, to) : []);
const dayLabel = (t: number) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(t * 1000));

/** The newest step of a step line eased from its old level to its new one (Talos's lane on a cut). */
function glideSteps(ps: Point[], k: number): Point[] {
  if (k >= 1) return ps;
  let i = ps.length - 1;
  while (i > 0 && !(ps[i].t === ps[i - 1].t && ps[i].price !== ps[i - 1].price)) i--;
  if (i <= 0) return ps;
  const [a, b] = [ps[i - 1].price, ps[i].price];
  return ps.map((p, j) => (j >= i ? { ...p, price: lerp(a, b, k) } : p));
}

/** Pushes labels apart vertically so none sits closer than `gap` (or the one above's own height) to the next. */
function spread<T extends { y: number; h?: number }>(items: T[], gap: number, lo: number, hi: number): T[] {
  const s = [...items].sort((a, b) => a.y - b.y).map((it) => ({ ...it }));
  for (let i = 1; i < s.length; i++) {
    const need = Math.max(gap, (s[i - 1].h ?? 0) + 4);
    if (s[i].y - s[i - 1].y < need) s[i].y = s[i - 1].y + need;
  }
  const over = s.length ? s[s.length - 1].y - hi : 0;
  if (over > 0) for (const it of s) it.y -= over;
  for (let i = 0; i < s.length; i++) s[i].y = Math.max(lo + i * gap, s[i].y);
  return s;
}

/** A label on the plot. Two lines (`head` over the outcome) when one line would not fit beside its mark. */
type Label = {
  key: string;
  x: number;
  y: number;
  end: boolean;
  text: string;
  tone?: End["kind"];
  head?: string;
  two?: boolean;
  h?: number;
};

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
  const gutter = width < 480 ? NARROW : GUTTER;
  const R = axes ? width - gutter : width - PAD;
  const B = height - (axes ? TIME_AXIS + (cuts ? SIZE_BAR + 10 : 0) : PAD);
  const dom = props.xDomain ?? d.t;
  const x = axes ? kneeScale(dom, [4, R - INSET], props.knee) : scale(d.t, [PAD, R]);
  const yd = props.yDomain ?? d.price;
  const y = scale(yd, [B, PAD]);
  /** In the instrument, a line starts at the camera's left edge; marks left of it are not drawn. */
  const trim = (ps: Point[]) => (axes && ps.length ? trimFrom(ps, dom[0]) : ps);
  const vis = (t: number) => !axes || t >= dom[0];
  const on = (line: Point[], t: number) => ({ cx: x(t), cy: y(priceAt(line, t)) });

  // The liq line: only the levels reached, the newest sliding in from the one before.
  const glide = props.glide ?? 1;
  const levels = view.marks.liq.map((p, i, a) =>
    i === a.length - 1 && i > 0 ? { ...p, price: lerp(a[i - 1].price, p.price, glide) } : p,
  );
  const end = view.marks.end;
  const hit = end?.kind === "liquidated" ? end : undefined;
  const line = view.points;
  const before = hit ? cut(points, hit.t) : line;
  const past = hit ? after(points, hit.t, now) : [];
  const head = line[line.length - 1];
  const ends = [
    ...view.lanes.flatMap((l) => (l.end ? [{ end: l.end, line: l.points }] : [])),
    ...(end ? [{ end, line: points }] : []),
  ].filter((e) => vis(e.end.t));
  const lanesNow = view.lanes.map((l) => ({
    ...l,
    shown: glideSteps(cut(l.points, l.end ? Math.min(now, l.end.t) : now), axes && !l.end ? glide : 1),
  }));
  const area = (ps: Point[]) =>
    ps.length > 1 ? `${linePath(ps, x, y)}L${x(ps[ps.length - 1].t)} ${B}L${x(ps[0].t)} ${B}Z` : "";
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
        duration: 420,
        easing: "cubic-bezier(0.25, 1, 0.5, 1)",
      });
    }
    was.current = hitKey;
    // `on` and `points` follow hitKey; the punch fires only when the liquidation first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hitKey]);

  // Right-edge tags: the live price on the line's head, the liq level, and Talos's own liq level in act 2.
  const talosLane = lanesNow.find((l) => l.id === "talos" && !l.end && l.shown.length > 0);
  const nCuts = view.marks.cuts?.length ?? 0;
  const tags = axes
    ? spread(
        [
          ...(levels.length
            ? [
                {
                  y: y(levels[levels.length - 1].price),
                  text: `liq ${gutter < GUTTER ? "" : "$"}${levels[levels.length - 1].price.toFixed(1)}`,
                  k: hit ? "tag-hit" : "tag-liq",
                },
              ]
            : []),
          ...(talosLane
            ? [
                {
                  y: y(talosLane.shown[talosLane.shown.length - 1].price),
                  text: `liq ${gutter < GUTTER ? "" : "$"}${talosLane.shown[talosLane.shown.length - 1].price.toFixed(1)}`,
                  k: "tag-act",
                },
              ]
            : []),
          { y: y(head.price), text: money(head.price), k: "tag-price" },
        ],
        TAG_H + 2,
        PAD,
        B,
      )
    : [];

  // Where the drawn price line runs, in px, so a label can pick the side of its mark the line is not on.
  const drawn = axes ? trim(line).map((p) => [x(p.t), y(p.price)] as const) : [];
  const free = (x0: number, x1: number, yb: number) => {
    const [top, bot] = [yb - 12, yb + 4];
    for (let i = 1; i < drawn.length; i++) {
      const [[ax, ay], [bx, by]] = [drawn[i - 1], drawn[i]];
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < top || Math.min(ay, by) > bot) continue;
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / 3));
      for (let k = 0; k <= n; k++) {
        const [sx, sy] = [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n];
        if (sx >= x0 && sx <= x1 && sy >= top && sy <= bot) return false;
      }
    }
    return true;
  };
  /** The first spot whose text clears the line: [x, baseline, anchored at its end]. */
  const pick = (w: number, spots: [number, number, boolean][]) =>
    spots.find(([sx, sy, e]) => sy > PAD && sy < B - 2 && free(e ? sx - w : sx, e ? sx : sx + w, sy)) ?? spots[0];

  // Labels on the plot: a dead lane's under its line, left of its cross (the price was above it until then), on two
  // lines when one won't fit; a live lane's at its right end; a lane that died before the camera's left edge points
  // back to it; the open end's beside its check, on the side the line is not. All kept apart, clear of the size bar.
  const labels: Label[] = [];
  if (axes) {
    for (const l of lanesNow) {
      const last = l.shown[l.shown.length - 1];
      const text = l.end ? `${l.label}: ${outcome(l.end)}` : l.label;
      const w = text.length * CH;
      const base = { key: l.id, text, tone: l.end?.kind, head: `${l.label}:` };
      if (l.end && !vis(l.end.t)) {
        labels.push({ ...base, x: 8, y: PAD + 12, end: false, text: `← ${text}`, head: `← ${l.label}:` });
        continue;
      }
      const px = x(last.t);
      const ly = y(last.price);
      const gap = l.end ? MARK.end + 6 : 10;
      const yy = ly + 18 < B - 6 ? ly + 18 : ly - 10;
      if (px - gap - w >= 4) labels.push({ ...base, x: px - gap, end: true, y: yy });
      else if (px + gap + w <= R - 4) labels.push({ ...base, x: px + gap, end: false, y: yy });
      else {
        const w2 = Math.max(base.head.length, text.length - base.head.length - 1) * CH;
        const end = px - gap - w2 >= 4;
        const lx = end ? px - gap : Math.max(4, Math.min(px + gap, R - 4 - w2));
        labels.push({ ...base, x: lx, end, y: Math.min(yy, B - 22), two: true, h: 26 });
      }
    }
    if (end?.kind === "open" && vis(end.t)) {
      const { cx, cy } = on(points, end.t);
      const rising = priceAt(points, end.t - (dom[1] - dom[0]) * 0.04) < priceAt(points, end.t);
      const text = outcome(end);
      labels.push({
        key: "end",
        x: cx - MARK.end - 6,
        y: rising || cy + 28 > B ? cy - MARK.end - 6 : cy + MARK.end + 16,
        end: true,
        text,
        tone: "open",
      });
    }
  }
  const placed = spread(labels, LABEL_GAP, PAD + 4, B - 6);

  const ticks = axes ? priceTicks(yd, Math.max(3, Math.min(6, Math.floor((B - PAD) / 70)))) : [];
  const kneeOn = axes && props.knee && props.knee[1] < 0.98 && props.knee[0] > dom[0] && props.knee[0] < dom[1];
  const rawTimes = axes ? timeTicks(dom, Math.max(3, Math.floor((R - 4) / 120))) : [];
  // The days view names its first day at the left edge, where the night sits, and drops ticks too close to it.
  const times = kneeOn
    ? [
        { t: dom[0], label: dayLabel(dom[0]), anchor: "start" as const },
        ...rawTimes.filter((v) => x(v.t) - x(dom[0]) > 64).map((v) => ({ ...v, anchor: "middle" as const })),
      ]
    : rawTimes.map((v) => ({ ...v, anchor: "middle" as const }));
  const sizeY = scale([0, 1], [B + 10 + SIZE_BAR, B + 10]);
  const sizeSteps = (view.marks.cuts ?? []).filter(vis);
  const size = [
    { t: dom[0], price: 0.75 ** ((view.marks.cuts ?? []).length - sizeSteps.length) },
    ...sizeSteps.map((t, i, a) => {
      const n = (view.marks.cuts ?? []).length - a.length + i + 1;
      const level = 0.75 ** n;
      return { t, price: i === a.length - 1 ? lerp(0.75 ** (n - 1), level, glide) : level };
    }),
  ];
  const sizeNow = size[size.length - 1].price;
  const foot = cuts ? sizeY(0) : B; // the time ticks hang from the size bar when there is one

  const loss =
    axes && hit && entry !== undefined
      ? bandPath(trim(after(points, props.lossFrom ?? t0, hit.t)), entry, -1, x, y)
      : "";
  const up = props.upside;
  const upPath = axes && up && entry !== undefined ? bandPath(trim(after(points, up.from, now)), entry, 1, x, y) : "";
  const upTop = up ? y(Math.max(...after(points, up.from, Math.max(up.from + 1, now)).map((p) => p.price))) : PAD;
  const backupHead =
    axes && marks.backup && now > marks.backup.from && now < marks.backup.to ? on(points, now) : undefined;
  const entryText = props.entry ? `${props.entry.label} · ${money(props.entry.price)}` : "";
  const xl = kneeOn ? x(props.knee![0]) + 10 : 12;
  const entrySpot =
    axes && entry !== undefined
      ? pick(entryText.length * CH, [
          [R - INSET - 4, y(entry) - 8, true],
          [R - INSET - 4, y(entry) + 16, true],
          [xl, y(entry) - 8, false],
          [xl, y(entry) + 16, false],
        ])
      : undefined;
  // "+$62 if you were still in": by the line's head, on the side the line is not.
  // On a narrow plot it breaks before its caveat in brackets, onto a second line.
  const upLines = up?.label
    ? up.label.length * CH > R - INSET - 24 && up.label.includes(" (")
      ? [up.label.slice(0, up.label.indexOf(" (")), up.label.slice(up.label.indexOf(" (") + 1)]
      : [up.label]
    : [];
  const upSpot =
    up?.label && upPath
      ? pick(Math.max(...upLines.map((s) => s.length)) * CH, [
          [x(head.t) - 16, y(head.price) - 10 - (upLines.length - 1) * 14, true],
          [x(head.t) - 16, y(head.price) + 22, true],
          [R - INSET - 4, y(entry!) - 12, true],
        ])
      : undefined;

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
            <rect x="0" y="0" width={axes ? R : x(now) + MARK.end} height={height} />
          </clipPath>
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
            {!cuts && <line className="axis" x1={4} x2={R} y1={B} y2={B} />}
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
          {axes && <path className="area" d={area(trim(before))} />}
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
          {levels.length > 0 && <path className="liq" d={stepPath(levels, x, y, axes ? dom[1] : t1)} />}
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
            <text x={R + 10} y={sizeY(0) - 4} className={nCuts ? "size-read on" : "size-read"}>
              {Math.round(sizeNow * 100)}%
            </text>
            <text x={8} y={sizeY(0) - 8} className="size-label">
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
          const { cx, cy } = on(l, e.t);
          const g = MARK.endGlyph;
          return (
            <g key={`${e.kind}${e.t}`} className={`end end-${e.kind}`}>
              {axes && <circle className="shock" r={MARK.end} cx={cx} cy={cy} />}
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
              <tspan key={s} x={upSpot[0]} dy={i ? 14 : 0}>
                {s}
              </tspan>
            ))}
          </text>
        )}
        {placed.map((l) => (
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
        {props.playhead && (
          <g className="playhead" aria-hidden="true">
            <line x1={x(now)} x2={x(now)} y1={PAD - 8} y2={B} />
            <path d={`M${x(now) - 5} ${PAD - 14}h10l-5 7z`} />
          </g>
        )}
        {tags.map((t) => (
          <g key={t.k} className={`tag ${t.k}`} transform={`translate(${R + 4} ${t.y - TAG_H / 2})`}>
            <rect width={gutter - 6} height={TAG_H} rx={3} />
            <text x={6} y={14}>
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
