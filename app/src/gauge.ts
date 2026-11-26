// Pure helpers for <ShieldLogo/> and <ShieldGauge/>: geometry, clamping, ring arcs and the accessible label. No DOM,
// so the unit tests load it as is.

export type GaugeState = "watching" | "acting" | "saved" | "liquidated";

export const STATE_WORD: Record<GaugeState, string> = {
  watching: "Watching",
  acting: "Talos acting",
  saved: "Still open",
  liquidated: "Liquidated",
};

/** Shared shield geometry in a 200x200 viewBox: the logo and the gauge are the same drawing. */
export const SHIELD = {
  rim: 82, // the gauge draws the reserve on the rim
  rimWidth: 16,
  face: 52, // and the distance to liquidation on the inner ring
  faceWidth: 10, // the gauge's ring; the logo draws it lighter (logoFaceWidth) so it holds at 20px
  logoFaceWidth: 7,
  boss: 20,
  open: 20 / 360, // the rim's opening at 12 o'clock, where the index mark sits
  // The index mark: a triangle 16 wide (inside the opening's ~28px chord at r=82) from just above the rim (y 12)
  // down to just above the inner ring (y 42, face top edge is 100 - 52 - 5 = 43).
  mark: "M92 12h16l-8 30z",
  pulse: { gap: 12, width: 3 }, // the acting pulse ring sits this far outside the rim
} as const;

/** Clamps to [0, 1]; NaN counts as 0 so a missing reading draws an empty ring, never a full one. */
export const clamp01 = (x: number): number => (Number.isNaN(x) ? 0 : Math.min(1, Math.max(0, x)));

/**
 * `stroke-dasharray` / `stroke-dashoffset` parts that draw `fraction` of a circle of radius `r`, clockwise from
 * 12 o'clock (the circle is rotated -90deg), skipping an `open` share of the circle centred on the top.
 */
export function arc(fraction: number, r: number, open = 0): { dash: number; gap: number; offset: number } {
  const length = 2 * Math.PI * r;
  const dash = clamp01(fraction) * (1 - open) * length;
  return { dash, gap: length - dash, offset: (-open * length) / 2 };
}

/** SVG props that draw an `arc()` on a circle. */
export function dash(a: { dash: number; gap: number; offset: number }) {
  return { strokeDasharray: `${a.dash} ${a.gap}`, strokeDashoffset: a.offset };
}

export const pct = (x: number) => `${Math.round(clamp01(x) * 100)}%`;

/** `value` is the distance to liquidation and `reserve` the backup left, both 0..1. */
export function gaugeLabel(value: number, reserve: number, state: GaugeState): string {
  return `Talos gauge: ${pct(value)} from liquidation, reserve ${pct(reserve)}, ${STATE_WORD[state]}`;
}
