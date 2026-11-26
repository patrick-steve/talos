// The story's instrument: the price line, the sliding liquidation line, the alarm, the backup path, cuts, the end
// marker and up to three lanes, drawn from chart.ts. `progress` (0..1) reveals it left to right; with reduced motion it
// always shows the end frame. Text sits in HTML around the SVG so it stays legible when the chart scales down.
import { useId, useSyncExternalStore } from "react";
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
  reveal,
  scale,
  stepPath,
  type Lane,
  type Marks,
  type Point,
} from "./chart";
import { GLYPH, GLYPH_BOX } from "./gauge";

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
const PRICE_PAD = 6; // dollars above and below the data

type Props = { width: number; height: number; points: Point[]; marks: Marks; lanes?: Lane[]; progress?: number };

export function PriceChart({ width, height, points, marks, lanes = [], progress = 1 }: Props) {
  const clip = useId();
  const shown = useReducedMotion() ? 1 : Math.min(1, Math.max(0, progress));
  const kept = chartLanes(lanes);
  const all = [...points, ...marks.liq, ...kept.flatMap((l) => l.points)];
  const d = extent(all, PRICE_PAD);
  const x = scale(d.t, [PAD, width - PAD]);
  const y = scale(d.price, [height - PAD, PAD]);
  const [t0, t1] = [points[0].t, points[points.length - 1].t];
  const now = t0 + shown * (t1 - t0);
  const view = reveal(now, points, marks, kept);
  const on = (line: Point[], t: number) => ({ cx: x(t), cy: y(priceAt(line, t)) });
  // Lane ends sit on their lane's line, the chart's own end on the price.
  const ends = [
    ...view.lanes.flatMap((l) => (l.end ? [{ end: l.end, line: l.points }] : [])),
    ...(view.marks.end ? [{ end: view.marks.end, line: points }] : []),
  ];

  return (
    <figure className="chart">
      <div className="chart-head" aria-hidden="true">
        <span className="chart-liq">
          {marks.liq.length > 0 && `liq $${marks.liq.map((p) => p.price).join(" → $")}`}
        </span>
        <time className="clock">{clock(now)} UTC</time>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={chartLabel(view.points, view.marks, view.lanes)}>
        <clipPath id={clip}>
          <rect x="0" y="0" width={x(now) + MARK.end} height={height} />
        </clipPath>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="rule" x1={PAD} x2={width - PAD} y1={height * f} y2={height * f} />
        ))}
        <line className="axis" x1={PAD} x2={width - PAD} y1={height - PAD} y2={height - PAD} />
        <g clipPath={`url(#${clip})`} fill="none">
          {marks.liq.length > 0 && <path className="liq" d={stepPath(marks.liq, x, y, t1)} />}
          {kept.map((l) => (
            <path key={l.id} className="lane" style={{ strokeDasharray: l.dash }} d={linePath(l.points, x, y)} />
          ))}
          <path className="price" d={linePath(points, x, y)} />
          {marks.backup && (
            <path className="backup" d={linePath(between(points, marks.backup.from, marks.backup.to), x, y)} />
          )}
        </g>
        {view.marks.cuts?.map((t) => {
          const { cx, cy } = on(points, t);
          const at = `translate(${cx - MARK.cut / 2} ${cy - MARK.cutLift}) scale(${MARK.cut / GLYPH_BOX})`;
          return <path key={t} className="cut" d={GLYPH.cut} transform={at} />;
        })}
        {view.marks.alarm !== undefined && <circle className="alarm" r={MARK.dot} {...on(points, view.marks.alarm)} />}
        {ends.map(({ end, line }) => {
          const { cx, cy } = on(line, end.t);
          const g = MARK.endGlyph;
          return (
            <g key={`${end.kind}${end.t}`} className={`end end-${end.kind}`}>
              <circle r={MARK.end} cx={cx} cy={cy} />
              <path
                d={GLYPH[end.kind === "open" ? "saved" : "liquidated"]}
                transform={`translate(${cx - g / 2} ${cy - g / 2}) scale(${g / GLYPH_BOX})`}
              />
            </g>
          );
        })}
      </svg>
      {kept.length > 0 && (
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
