// The Talos mark: a round Greek shield whose rim opens at the top for one sharp index mark, so it reads as a shield
// and an instrument at once. Drawn in currentColor.
import { arc, SHIELD } from "./gauge";

/** SVG props that draw an `arc()` on a circle. */
export function dash(a: { dash: number; gap: number; offset: number }) {
  return { strokeDasharray: `${a.dash} ${a.gap}`, strokeDashoffset: a.offset };
}

export const IndexMark = () => <path d="M92 12h16l-8 30z" fill="currentColor" />;

export function ShieldLogo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" role="img">
      <title>Talos</title>
      <g transform="rotate(-90 100 100)" fill="none" stroke="currentColor">
        <circle cx="100" cy="100" r={SHIELD.rim} strokeWidth="16" {...dash(arc(1, SHIELD.rim, SHIELD.open))} />
        <circle cx="100" cy="100" r={SHIELD.face} strokeWidth="7" />
      </g>
      <circle cx="100" cy="100" r={SHIELD.boss} fill="currentColor" />
      <IndexMark />
    </svg>
  );
}
