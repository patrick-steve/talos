// One liquidation's card: header, a mini chart in the story chart's language (chart.ts), both replay rows, and the
// outcome as a word and a glyph, never colour alone.
import type { ReactNode } from "react";
import { clock, linePath, priceAt, scale, stepPath, type Point } from "../chart";
import { GLYPH, GLYPH_BOX } from "../gauge";
import { StateGlyph } from "../ShieldGauge";
import { SHRINK_FRACTION } from "../../../sdk/src/lanes.js";
import type { Checked, Replay } from "../../../sdk/src/replay.js";
import { card, usd } from "./copy.js";

const W = 600; // viewBox units
const H = 180;
const PAD = 14;
const BAR = 12; // the size bar under the plot
const END = 9; // the real liquidation's disc

/** A legend entry: a sample of the chart's own mark, drawn with the same classes. */
function Key({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li>
      <svg viewBox="0 0 32 8" className="dash-sample" fill="none">
        {mark}
      </svg>
      {children}
    </li>
  );
}

function MiniChart({ r }: { r: Checked }) {
  const pts = r.points;
  const [t0, t1] = [pts[0].t, pts[pts.length - 1].t];
  const real = Math.floor(r.liq.time / 1000);
  const moved = r.landed !== null && r.landed < t1;
  const near = [...pts.map((p) => p.price), r.liq.markPx];
  const [lo, hi] = [Math.min(...near), Math.max(...near)];
  // The line the backup moved is drawn only near the price; far off it would flatten the price (the story says it).
  const slid = moved && r.liqAfter > lo - (hi - lo) / 2 && r.liqAfter < hi + (hi - lo) / 2;
  const liq: Point[] = [{ t: t0, price: r.liq.markPx }, ...(slid ? [{ t: r.landed!, price: r.liqAfter }] : [])];
  const prices = [...near, ...liq.map((p) => p.price)];
  const bottom = H - PAD - (r.cuts.length ? BAR + PAD : 0);
  const x = scale([t0, t1], [PAD, W - PAD]);
  const y = scale([Math.min(...prices), Math.max(...prices)], [bottom, PAD]);
  const at = (t: number) => ({ cx: x(t), cy: y(priceAt(pts, t)) });
  const size = [
    { t: t0, price: 1 },
    ...r.cuts.map((t, i) => ({ t, price: (1 - SHRINK_FRACTION) ** (i + 1) })),
    ...(r.cutsLiq !== null ? [{ t: r.cutsLiq, price: 0 }] : []),
  ];
  const ys = scale([0, 1], [H - PAD, H - PAD - BAR]);
  const label = [
    `Price ${usd(pts[0].price)} to ${usd(pts[pts.length - 1].price)}, ${clock(t0).slice(0, 5)} to ${clock(t1).slice(0, 5)} UTC`,
    `liquidation line ${usd(r.liq.markPx)}${moved ? `, ${usd(r.liqAfter)} once the backup landed at ${clock(r.landed!)}` : ""}`,
    ...(r.alarm !== null ? [`alarm ${clock(r.alarm)}`] : []),
    ...(r.cuts.length ? [`${r.cuts.length} cut${r.cuts.length > 1 ? "s" : ""} of 25%`] : []),
    `real liquidation ${clock(real)}`,
  ].join("; ");
  const end = { cx: x(real), cy: y(r.liq.markPx) };
  return (
    <figure className="chart check-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <line className="axis" x1={PAD} x2={W - PAD} y1={bottom} y2={bottom} />
        <g fill="none">
          <path
            className="liq"
            d={
              slid || !moved ? stepPath(liq, x, y, t1) : linePath([liq[0], { t: r.landed!, price: r.liq.markPx }], x, y)
            }
          />
          <path className="price" d={linePath(pts, x, y)} />
          {r.cuts.length > 0 && (
            <path className="size" d={`${stepPath(size, x, ys, t1)}L${x(t1)} ${ys(0)}L${x(t0)} ${ys(0)}Z`} />
          )}
        </g>
        {r.cuts.map((t) => {
          const { cx, cy } = at(t);
          return <line key={t} className="cut" x1={cx} x2={cx} y1={cy - 14} y2={cy + 14} />;
        })}
        {moved && <circle className="landed" r={9} {...at(r.landed!)} />}
        {r.alarm !== null && r.alarm >= t0 && <circle className="alarm" r={5} {...at(r.alarm)} />}
        <g className="end end-liquidated">
          <circle r={END} {...end} />
          <path
            d={GLYPH.liquidated}
            transform={`translate(${end.cx - END * 0.7} ${end.cy - END * 0.7}) scale(${(END * 1.4) / GLYPH_BOX})`}
          />
        </g>
      </svg>
      <ul className="chart-legend" aria-hidden="true">
        <Key mark={<path className="price" d="M0 4H32" />}>price</Key>
        <Key mark={<path className="liq" d="M0 4H32" />}>
          liquidation line{moved && !slid && `, moved off the chart to ${usd(r.liqAfter)} when the backup landed`}
        </Key>
        {r.alarm !== null && <Key mark={<circle className="alarm" r={3.5} cx={16} cy={4} />}>alarm</Key>}
        {moved && <Key mark={<circle className="landed" r={3} cx={16} cy={4} />}>backup landed</Key>}
        {r.cuts.length > 0 && <Key mark={<path className="cut" d="M16 0V8" />}>cut, size bar below</Key>}
        <Key
          mark={
            <g className="end end-liquidated">
              <circle r={4} cx={16} cy={4} />
            </g>
          }
        >
          real liquidation
        </Key>
      </ul>
    </figure>
  );
}

export function ResultCard({ r, sample = false, label }: { r: Replay; sample?: boolean; label?: string }) {
  const c = card(r, sample);
  return (
    <article className="check-card" data-state={r.outcome}>
      {label && <p className="caveat">{label}</p>}
      <h3 className="check-head">{c.head}</h3>
      <p className="check-word">
        <StateGlyph state={r.outcome} />
        {c.word}
      </p>
      {r.outcome !== "unknown" && <MiniChart r={r} />}
      {c.story.map((s) => (
        <p key={s}>{s}</p>
      ))}
      {c.rows.length > 0 && (
        <dl className="check-rows">
          {c.rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}:</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.caveat && <p className="caveat check-card-caveat">{c.caveat}</p>}
    </article>
  );
}
