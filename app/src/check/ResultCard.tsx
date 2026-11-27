// One liquidation's result, outcome first: a big mark and the outcome word, then a mini chart in the story chart's
// language (chart.ts) drawn at true pixel size with a price tag, a liq tag and, when the backup pushed the liquidation
// line far away, an arrow off the chart saying where to; then the story, and both replay rows only when they differ.
// The outcome is a word and a glyph, never colour alone. The first results show as cards; the rest as compact rows
// that open in place (no card inside a card). One shared key above them explains the marks.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { clock, linePath, priceAt, priceTicks, scale, stepPath, type Point } from "../chart";
import { GLYPH, GLYPH_BOX, type GaugeState } from "../gauge";
import { StateGlyph } from "../ShieldGauge";
import { SHRINK_FRACTION } from "../../../sdk/src/lanes.js";
import type { Checked, Replay } from "../../../sdk/src/replay.js";
import { card, usd } from "./copy.js";

const PAD = 14;
const GUTTER = 88; // the right-edge tags, in px; it widens to fit the widest tag ("liq → $0.1495")
const CH = 7.4; // one 12px JetBrains Mono character with the body's tracking: tags are sized to their text
const TAG_PAD = 8;
const INSET = 16; // the plot ends this far left of the tags, so the end mark never sits on one
const BAR = 12; // the size bar under the plot
const END = 9; // the real liquidation's disc, and the open mark at the replay's end
const TAG_H = 20;

/** A key entry: a sample of the chart's own mark, drawn with the same classes. */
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

/** The one key for every chart below it. */
export function ChartKey() {
  return (
    <div className="chart check-key" aria-hidden="true">
      <ul className="chart-legend">
        <Key mark={<path className="price" d="M0 4H32" />}>price</Key>
        <Key mark={<path className="liq" d="M0 4H32" />}>liquidation line</Key>
        <Key mark={<circle className="alarm" r={3.5} cx={16} cy={4} />}>alarm</Key>
        <Key mark={<circle className="landed" r={3} cx={16} cy={4} />}>backup landed</Key>
        <Key mark={<path className="cut" d="M16 0V8" />}>cut, size bar below</Key>
        <Key mark={<circle className="real-ring" r={3} cx={16} cy={4} />}>your real liquidation</Key>
        <Key
          mark={
            <g className="end end-open">
              <circle r={4} cx={16} cy={4} />
            </g>
          }
        >
          still open in the replay
        </Key>
      </ul>
    </div>
  );
}

/** The element's width in px, so the chart draws at true size: its mono tags never scale. */
function useWidth(ref: RefObject<HTMLElement | null>) {
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const width = Math.round(e.contentRect.width);
      if (width > 0) setW(width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function MiniChart({ r }: { r: Checked }) {
  const box = useRef<HTMLElement>(null);
  const W = useWidth(box);
  const H = W < 480 ? 170 : 210;
  const pts = r.points;
  const [t0, t1] = [pts[0].t, pts[pts.length - 1].t];
  const real = Math.floor(r.liq.time / 1000);
  const moved = r.landed !== null && r.landed < t1;
  const near = [...pts.map((p) => p.price), r.liq.markPx];
  const [lo, hi] = [Math.min(...near), Math.max(...near)];
  // The line the backup moved is drawn only near the price; far off it would flatten the price, so an arrow at the
  // plot's edge says where it went instead.
  const slid = moved && r.liqAfter > lo - (hi - lo) / 2 && r.liqAfter < hi + (hi - lo) / 2;
  const off = moved && !slid ? (r.liqAfter < lo ? "down" : "up") : null;
  const liq: Point[] = [{ t: t0, price: r.liq.markPx }, ...(slid ? [{ t: r.landed!, price: r.liqAfter }] : [])];
  const prices = [...near, ...liq.map((p) => p.price)];
  const last = pts[pts.length - 1].price;
  const liqNow = slid ? r.liqAfter : r.liq.markPx;
  const priceText = usd(last);
  const liqText = off ? `liq → ${usd(r.liqAfter)}` : `liq ${usd(liqNow)}`;
  const tagW = (s: string) => Math.ceil(s.length * CH) + 2 * TAG_PAD;
  const gutter = Math.max(GUTTER, tagW(priceText) + 6, tagW(liqText) + 6);
  const R = W - gutter;
  const bottom = H - PAD - (r.cuts.length ? BAR + PAD : 0) - 4;
  const x = scale([t0, t1], [PAD, R - INSET]);
  const [p0, p1] = [Math.min(...prices), Math.max(...prices)];
  const padY = (p1 - p0) * 0.06;
  const yd: [number, number] = [p0 - padY, p1 + padY];
  const y = scale(yd, [bottom, PAD + 6]);
  const at = (t: number) => ({ cx: x(t), cy: y(priceAt(pts, t)) });
  const size = [
    { t: t0, price: 1 },
    ...r.cuts.map((t, i) => ({ t, price: (1 - SHRINK_FRACTION) ** (i + 1) })),
    ...(r.cutsLiq !== null ? [{ t: r.cutsLiq, price: 0 }] : []),
  ];
  const ys = scale([0, 1], [H - PAD, H - PAD - BAR]);
  const kept = r.outcome === "saved" || r.outcome === "cut";
  const label = [
    `Price ${usd(pts[0].price)} to ${usd(pts[pts.length - 1].price)}, ${clock(t0).slice(0, 5)} to ${clock(t1).slice(0, 5)} UTC`,
    `liquidation line ${usd(r.liq.markPx)}${moved ? `, ${usd(r.liqAfter)} once the backup landed at ${clock(r.landed!)}` : ""}`,
    ...(r.alarm !== null ? [`alarm ${clock(r.alarm)}`] : []),
    ...(r.cuts.length ? [`${r.cuts.length} cut${r.cuts.length > 1 ? "s" : ""} of 25%`] : []),
    `real liquidation ${clock(real)}`,
    ...(kept ? ["still open at the end of the replay"] : []),
  ].join("; ");
  const end = { cx: x(real), cy: y(r.liq.markPx) };
  const open = at(t1);
  // Tags at the right edge, kept apart: the price where the replay ends, and the liquidation line it ends with.
  const priceY = y(last);
  // Off the chart, the liq tag pins to the edge the line left by, and says where it went.
  let liqY = off === "down" ? bottom - TAG_H / 2 : off === "up" ? PAD + TAG_H / 2 : y(liqNow);
  if (Math.abs(priceY - liqY) < TAG_H + 2) liqY = priceY + (liqY >= priceY ? 1 : -1) * (TAG_H + 2);
  const tagY = [priceY, liqY];
  const ticks = priceTicks(yd, 3);
  const arrowX = moved ? x(r.landed!) : R;
  const arrowY = off === "down" ? bottom - 2 : PAD + 2;

  return (
    <figure className="chart check-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} style={{ height: H }}>
        <g aria-hidden="true">
          {ticks.map((v) => (
            <line key={v} className="rule" x1={PAD} x2={R} y1={y(v)} y2={y(v)} />
          ))}
          <line className="axis" x1={PAD} x2={R} y1={bottom} y2={bottom} />
          <line className="axis" x1={R} x2={R} y1={PAD} y2={bottom} />
        </g>
        <g className="draw">
          <g fill="none">
            <path
              className="liq"
              d={
                slid || !moved
                  ? stepPath(liq, x, y, t1)
                  : linePath([liq[0], { t: r.landed!, price: r.liq.markPx }], x, y)
              }
            />
            <path className="price" d={linePath(pts, x, y)} />
            {r.cuts.length > 0 && (
              <path className="size" d={`${stepPath(size, x, ys, t1)}L${x(t1)} ${ys(0)}L${x(t0)} ${ys(0)}Z`} />
            )}
          </g>
          {r.cuts.map((t) => {
            const { cx, cy } = at(t);
            return <line key={t} className="cut" x1={cx - 8} x2={cx + 8} y1={cy} y2={cy} />;
          })}
          {moved && <circle className="landed" r={7} {...at(r.landed!)} />}
          {r.alarm !== null && r.alarm >= t0 && <circle className="alarm" r={5} {...at(r.alarm)} />}
          {kept ? (
            // Saved: the real liquidation is only a ring, so the green mark wins the eye.
            <circle className="real-ring" r={END} {...end} />
          ) : (
            <g className="end end-liquidated">
              <circle r={END} {...end} />
              <path
                d={GLYPH.liquidated}
                transform={`translate(${end.cx - END * 0.7} ${end.cy - END * 0.7}) scale(${(END * 1.4) / GLYPH_BOX})`}
              />
            </g>
          )}
          {off && (
            // The liquidation line left the chart when the backup landed: an arrow there points the way the tag says.
            <g className="check-off" aria-hidden="true">
              <path
                d={
                  off === "down"
                    ? `M${arrowX} ${arrowY - 16}V${arrowY}m-5 -6 5 6 5 -6`
                    : `M${arrowX} ${arrowY + 16}V${arrowY}m-5 6 5 -6 5 6`
                }
              />
            </g>
          )}
        </g>
        {kept && (
          // Fades in as the drawn line reaches the replay's end, not before it.
          <g className="end end-open check-open check-tail">
            <circle r={END + 2} {...open} />
            <path
              d={GLYPH.saved}
              transform={`translate(${open.cx - END * 0.8} ${open.cy - END * 0.8}) scale(${(END * 1.6) / GLYPH_BOX})`}
            />
          </g>
        )}
        <g aria-hidden="true">
          {ticks.map((v) =>
            tagY.some((t) => Math.abs(t - y(v)) < TAG_H) ? null : (
              <text key={v} className="tick" x={R + 8} y={y(v) + 4}>
                {usd(v)}
              </text>
            ),
          )}
          <g className="tag tag-price check-tail" transform={`translate(${R + 4} ${priceY - TAG_H / 2})`}>
            <rect width={tagW(priceText)} height={TAG_H} rx={3} />
            <text x={TAG_PAD} y={14}>
              {priceText}
            </text>
          </g>
          {
            <g className={`tag tag-liq${off ? " tag-off" : ""}`} transform={`translate(${R + 4} ${liqY - TAG_H / 2})`}>
              <rect width={tagW(liqText)} height={TAG_H} rx={3} />
              <text x={TAG_PAD} y={14}>
                {liqText}
              </text>
            </g>
          }
        </g>
      </svg>
    </figure>
  );
}

/** The outcome as a mark you can read from across the room: the glyph in a ring of its colour. */
function Mark({ state }: { state: GaugeState }) {
  return (
    <span className="check-mark" aria-hidden="true">
      <StateGlyph state={state} />
    </span>
  );
}

function Body({ r, c }: { r: Replay; c: ReturnType<typeof card> }) {
  return (
    <>
      {r.outcome !== "unknown" && <MiniChart r={r} />}
      <div className="check-story">
        {c.story.map((s) => (
          <p key={s}>{s}</p>
        ))}
      </div>
      {c.rows.length > 0 && !c.same && (
        <dl className="check-rows">
          {c.rows.map(([k, v]) => (
            <div key={k} data-ok={v.startsWith("survived") || v === "not needed" || undefined}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.caveat && <p className="caveat check-card-caveat">{c.caveat}</p>}
    </>
  );
}

export function ResultCard({ r, sample = false, label }: { r: Replay; sample?: boolean; label?: string }) {
  const c = card(r, sample);
  return (
    <article className="check-card" data-state={r.outcome}>
      {label && <p className="caveat check-sample">{label}</p>}
      <header className="check-card-head">
        <Mark state={r.outcome} />
        <div>
          <p className="check-word">{c.word}</p>
          <h3 className="check-head">{c.head}</h3>
        </div>
      </header>
      <Body r={r} c={c} />
    </article>
  );
}

/** A later result as one row: outcome and header, opening in place to the same chart and rows. */
export function ResultRow({ r }: { r: Replay }) {
  const c = card(r);
  return (
    <details className="check-item" data-state={r.outcome}>
      <summary>
        <span className="check-item-word">
          <StateGlyph state={r.outcome} />
          {c.word}
        </span>
        <span className="check-head">{c.head}</span>
        <span className="check-toggle" aria-hidden="true" />
      </summary>
      <div className="check-item-body">
        <Body r={r} c={c} />
      </div>
    </details>
  );
}
