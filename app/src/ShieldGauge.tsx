// The instrument: the logo's shield drawn as a gauge. Rim = reserve left, inner ring = distance to liquidation, the
// index mark at the top is the liquidation line. State shows as colour, a glyph and a word, never colour alone.
import { arc, dash, gaugeLabel, pct, SHIELD, STATE_WORD, type GaugeState } from "./gauge";
import { IndexMark } from "./ShieldLogo";

const GLYPH: Record<GaugeState, string> = {
  watching: "M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3z", // open circle
  acting: "M8 13V3M3.5 7.5 8 3l4.5 4.5", // backup going in
  saved: "M3 8.5 6.5 12 13 4.5", // check
  liquidated: "M4 4l8 8M12 4l-8 8", // cross
};

export function StateGlyph({ state }: { state: GaugeState }) {
  return (
    <svg className="glyph" viewBox="0 0 16 16" aria-hidden="true">
      <path d={GLYPH[state]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

type Props = { value: number; reserve: number; state: GaugeState };

export function ShieldGauge({ value, reserve, state }: Props) {
  const c = { cx: 100, cy: 100 };
  return (
    <figure className="gauge" data-state={state} role="img" aria-label={gaugeLabel(value, reserve, state)}>
      <svg viewBox="0 0 200 200" aria-hidden="true">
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
        <circle {...c} r={SHIELD.boss} className="boss" />
        <g className="index">
          <IndexMark />
        </g>
      </svg>
      <figcaption>
        <span className="gauge-word">
          <StateGlyph state={state} />
          {STATE_WORD[state]}
        </span>
        <span className="gauge-reading">
          {pct(value)} from liquidation
          <br />
          reserve {pct(reserve)}
        </span>
      </figcaption>
    </figure>
  );
}
