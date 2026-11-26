// The Talos mark: a round Greek shield whose rim opens at the top for one sharp index mark, so it reads as a shield
// and an instrument at once. Drawn in currentColor.
import { arc, dash, SHIELD } from "./gauge";

export const IndexMark = () => <path d={SHIELD.mark} fill="currentColor" />;

/** `decorative` hides the mark from assistive tech when a visible "Talos" sits beside it. */
export function ShieldLogo({ size = 32, decorative = false }: { size?: number; decorative?: boolean }) {
  const a11y = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": "Talos" };
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" {...a11y}>
      <g transform="rotate(-90 100 100)" fill="none" stroke="currentColor">
        <circle
          cx="100"
          cy="100"
          r={SHIELD.rim}
          strokeWidth={SHIELD.rimWidth}
          {...dash(arc(1, SHIELD.rim, SHIELD.open))}
        />
        <circle cx="100" cy="100" r={SHIELD.face} strokeWidth={SHIELD.logoFaceWidth} />
      </g>
      <circle cx="100" cy="100" r={SHIELD.boss} fill="currentColor" />
      <IndexMark />
    </svg>
  );
}
