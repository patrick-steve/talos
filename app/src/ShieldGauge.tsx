// The instrument: the logo's shield drawn as a gauge. Rim = reserve left, inner ring = distance to liquidation, the
// index mark at the top is the liquidation line, and the boss shrinks with the position's size. State shows as colour,
// a glyph and a word, never colour alone.
import {
  arc,
  bossRadius,
  dash,
  gaugeLabel,
  gaugeReading,
  GLYPH,
  pct,
  SHIELD,
  STATE_WORD,
  type GaugeState,
} from "./gauge";
import { IndexMark } from "./ShieldLogo";

export function StateGlyph({ state }: { state: GaugeState }) {
  return (
    <svg className="glyph" viewBox="0 0 16 16" aria-hidden="true">
      <path d={GLYPH[state]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** `size` is the position left (0..1); `price` and `liq` give the reading its units. */
type Props = { value: number; reserve: number; state: GaugeState; size?: number; price?: number; liq?: number };

export function ShieldGauge({ value, reserve, state, size = 1, price, liq }: Props) {
  const c = { cx: 100, cy: 100 };
  return (
    <figure className="gauge" data-state={state}>
      <svg viewBox="0 0 200 200" role="img" aria-label={gaugeLabel(value, reserve, state, size)}>
        <g transform="rotate(-90 100 100)" fill="none">
          <circle
            {...c}
            r={SHIELD.rim}
            strokeWidth={SHIELD.rimWidth}
            className="track"
            {...dash(arc(1, SHIELD.rim, SHIELD.open))}
          />
          <circle
            {...c}
            r={SHIELD.rim}
            strokeWidth={SHIELD.rimWidth}
            className="reserve"
            {...dash(arc(reserve, SHIELD.rim, SHIELD.open))}
          />
          <circle {...c} r={SHIELD.face} strokeWidth={SHIELD.faceWidth} className="track" />
          <circle
            {...c}
            r={SHIELD.face}
            strokeWidth={SHIELD.faceWidth}
            className="distance"
            {...dash(arc(value, SHIELD.face))}
          />
        </g>
        {state === "acting" && (
          <circle
            {...c}
            r={SHIELD.rim + SHIELD.pulse.gap}
            className="pulse"
            fill="none"
            strokeWidth={SHIELD.pulse.width}
          />
        )}
        <circle {...c} r={bossRadius(size)} className="boss" />
        <g className="index">
          <IndexMark />
        </g>
      </svg>
      {/* The svg's label says all of this; the caption is its visual twin. */}
      <figcaption aria-hidden="true">
        <span className="gauge-word">
          <StateGlyph state={state} />
          {STATE_WORD[state]}
        </span>
        <span className="gauge-reading">
          {price !== undefined && liq !== undefined ? gaugeReading(price, liq) : `${pct(value)} from liquidation`}
          <br />
          reserve {pct(reserve)}
          {size < 1 && ` · size ${pct(size)}`}
        </span>
      </figcaption>
      <p className="sr-status" aria-live="polite">
        {STATE_WORD[state]}
      </p>
    </figure>
  );
}
