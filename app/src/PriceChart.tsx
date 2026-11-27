// The story's instrument: the price line over a faint area, the sliding liquidation line, the entry, the alarm, the
// backup path, cuts as blue ticks over a size bar, the end markers and up to three lanes labelled at their ends, drawn
// from chart.ts. `now` (or `progress`, 0..1) reveals it left to right; `xDomain` / `yDomain` let the story's camera
// zoom and refit between steps. With `axes` it draws as an instrument at true pixel size (the caller measures the box):
// a right-edge mono price axis, a time axis, a live price tag on the line's head and the liq level tagged on the line.
// With reduced motion it always shows the end frame and nothing eases.
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import {
  between,
  chartLabel,
  chartLanes,
  clock,
  extent,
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
const TIME_AXIS = 26;
const SIZE_BAR = 26; // the size bar under the plot when the chart has cuts
const CH = 7.2; // one mono character at 12px (JetBrains Mono advances 0.6em), to place labels without measuring
const TAG_H = 20;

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
  /** Draw the instrument: price and time axes, tags, area, labels in px. */
  axes?: boolean;
  entry?: { price: number; label: string };
  /** A dimmed earlier run under the line (Scene 5), with where it ended. */
  ghost?: { points: Point[]; end: End; opacity: number };
  /** A blue playhead at `now` while the story rewinds. */
  playhead?: boolean;
  /** 0..1: the newest liq level sliding in from the one before it. */
  glide?: number;
};

const money = (p: number) => `$${p.toFixed(2)}`;
const cut = (ps: Point[], now: number): Point[] =>
  ps[ps.length - 1].t > now ? [...ps.filter((p) => p.t < now), { t: now, price: priceAt(ps, now) }] : ps;
const after = (ps: Point[], from: number, to: number): Point[] => (from < to ? between(ps, from, to) : []);

/** Pushes labels apart vertically so none sits closer than `gap` to the next, keeping their order. */
function spread<T extends { y: number }>(items: T[], gap: number, lo: number, hi: number): T[] {
  const s = [...items].sort((a, b) => a.y - b.y).map((it) => ({ ...it }));
  for (let i = 1; i < s.length; i++) if (s[i].y - s[i - 1].y < gap) s[i].y = s[i - 1].y + gap;
  const over = s.length ? s[s.length - 1].y - hi : 0;
  if (over > 0) for (const it of s) it.y -= over;
  for (let i = 0; i < s.length; i++) s[i].y = Math.max(lo + i * gap, s[i].y);
  return s;
}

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
  const x = scale(props.xDomain ?? d.t, [axes ? 4 : PAD, R]);
  const yd = props.yDomain ?? d.price;
  const y = scale(yd, [B, PAD]);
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
  ];
  const lanesNow = view.lanes.map((l) => ({ ...l, shown: cut(l.points, l.end ? Math.min(now, l.end.t) : now) }));
  const area = (ps: Point[]) =>
    ps.length > 1 ? `${linePath(ps, x, y)}L${x(ps[ps.length - 1].t)} ${B}L${x(ps[0].t)} ${B}Z` : "";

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

  // Right-edge tags: the live price on the line's head and the liq level, kept apart.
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
          { y: y(head.price), text: money(head.price), k: "tag-price" },
        ],
        TAG_H + 2,
        PAD,
        B,
      )
    : [];
  const laneLabels = axes
    ? spread(
        lanesNow.map((l) => {
          const last = l.shown[l.shown.length - 1];
          const text = l.end ? `${l.label}: ${outcome(l.end)}` : l.label;
          const px = x(last.t);
          const w = text.length * CH;
          // Right of the line's end when it fits, else left of it, else against the plot's left edge.
          const left = px + 18 + w > R && px - 16 - w >= 4;
          const lx = left ? px - 16 : Math.max(4, Math.min(px + 16, R - 4 - w));
          // Outcomes that died sit under their line; the one still open sits over it, clear of the size bar.
          return { y: y(last.price) + (l.end?.kind === "open" ? -10 : 18), x: lx, left, text, id: l.id, end: l.end };
        }),
        16,
        PAD,
        B,
      )
    : [];
  const ticks = axes ? priceTicks(yd, Math.max(3, Math.min(6, Math.floor((B - PAD) / 70)))) : [];
  const times = axes ? timeTicks(props.xDomain ?? d.t, Math.max(3, Math.floor((R - 4) / 120))) : [];
  const sizeY = scale([0, 1], [B + 10 + SIZE_BAR, B + 10]);
  const size = [
    { t: (props.xDomain ?? d.t)[0], price: 1 },
    ...(view.marks.cuts ?? []).map((t, i) => ({ t, price: 0.75 ** (i + 1) })),
  ];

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
        <clipPath id={clip}>
          <rect x="0" y="0" width={axes ? R : x(now) + MARK.end} height={height} />
        </clipPath>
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
            {times.map((v) => (
              <text key={v.t} className="tick time" x={x(v.t)} y={height - 6} textAnchor="middle">
                {v.label}
              </text>
            ))}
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
          {axes && <path className="area" d={area(before)} />}
          {hit && axes && <path key={hit.t} className="area area-hit" d={area(cut(points, hit.t))} />}
          {props.entry && axes && (
            <g className="entry">
              <line x1={4} x2={R} y1={y(props.entry.price)} y2={y(props.entry.price)} />
            </g>
          )}
          {props.ghost && props.ghost.opacity > 0.01 && (
            <g className="ghost" style={{ opacity: props.ghost.opacity }}>
              <path className="price" d={linePath(props.ghost.points, x, y)} />
              <circle className="ghost-end" r={MARK.end} {...on(props.ghost.points, props.ghost.end.t)} />
            </g>
          )}
          {levels.length > 0 && (
            <path className="liq" d={stepPath(levels, x, y, axes ? (props.xDomain ?? d.t)[1] : t1)} />
          )}
          {hit && levels.length > 0 && (
            <path key={`hit${hit.t}`} className="liq liq-hit" d={stepPath(levels, x, y, axes ? hit.t : t1)} />
          )}
          {lanesNow.map((l) => (
            <path
              key={l.id}
              className="lane"
              style={{ strokeDasharray: l.dash }}
              d={linePath(axes ? l.shown : l.points, x, y)}
            />
          ))}
          <path className="price" d={linePath(axes ? before : points, x, y)} />
          {past.length > 1 && <path className="price price-past" d={linePath(past, x, y)} />}
          {marks.backup && (
            <path
              className="backup"
              d={linePath(
                axes
                  ? after(points, marks.backup.from, Math.min(now, marks.backup.to))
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
            {(view.marks.cuts ?? []).map((t) => (
              <line key={t} className="cut cut-tick" x1={x(t)} x2={x(t)} y1={sizeY(1) - 4} y2={sizeY(0)} />
            ))}
            <text x={R + 10} y={sizeY(0) - 4} className={nCuts ? "size-read on" : "size-read"}>
              {Math.round(0.75 ** nCuts * 100)}%
            </text>
            <text x={8} y={sizeY(1) - 6} className="size-label">
              size{nCuts ? `, ${nCuts} cut${nCuts > 1 ? "s" : ""} of 25%` : ""}
            </text>
          </g>
        )}
        {view.marks.cuts?.map((t) => {
          const { cx, cy } = on(points, t);
          // A notch across the falling line: on a near-vertical crash a vertical tick would vanish into it.
          if (axes) return <line key={t} className="cut cut-tick" x1={cx - 9} x2={cx + 9} y1={cy} y2={cy} />;
          const at = `translate(${cx - MARK.cut / 2} ${cy - MARK.cutLift}) scale(${MARK.cut / GLYPH_BOX})`;
          return <path key={t} className="cut" d={GLYPH.cut} transform={at} />;
        })}
        {axes && view.marks.backup && view.marks.backup.to <= now && (
          <g key={view.marks.backup.to}>
            <circle className="landed-pulse" r={MARK.dot + 1} {...on(points, view.marks.backup.to)} />
            <circle className="landed" r={MARK.dot + 1} {...on(points, view.marks.backup.to)} />
          </g>
        )}
        {view.marks.alarm !== undefined && <circle className="alarm" r={MARK.dot} {...on(points, view.marks.alarm)} />}
        {axes && !hit && <circle className="head" r={4} cx={x(head.t)} cy={y(head.price)} />}
        {ends.map(({ end: e, line: l }) => {
          const { cx, cy } = on(l, e.t);
          const g = MARK.endGlyph;
          return (
            <g key={`${e.kind}${e.t}`} className={`end end-${e.kind}`}>
              {axes && e === hit && <circle className="shock" r={MARK.end} cx={cx} cy={cy} />}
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
        {props.entry && axes && (
          // Over the lines, on its halo, so the price crossing the entry never hides who "you" are.
          <text className="entry-label" x={R - 8} y={y(props.entry.price) - 8} textAnchor="end">
            {props.entry.label} · {money(props.entry.price)}
          </text>
        )}
        {laneLabels.map((l) => (
          <text key={l.id} className="lane-label" x={l.x} y={l.y} textAnchor={l.left ? "end" : "start"}>
            {l.end ? (
              <>
                {l.text.slice(0, l.text.indexOf(":") + 1)}{" "}
                <tspan className={`end-${l.end.kind}`}>{outcome(l.end)}</tspan>
              </>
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
