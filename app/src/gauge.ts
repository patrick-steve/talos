// Pure helpers for <ShieldLogo/>, <ShieldGauge/> and the chart's markers: geometry, clamping, ring arcs, state glyphs,
// readings and the accessible label. No DOM, so the unit tests load it as is.

export type GaugeState = "watching" | "acting" | "cut" | "saved" | "tooFast" | "unknown" | "liquidated";

export const STATE_WORD: Record<GaugeState, string> = {
  watching: "Watching",
  acting: "Talos acting",
  cut: "Cut 25%",
  saved: "Still open",
  tooFast: "Too fast",
  unknown: "Couldn't check",
  liquidated: "Liquidated",
};

/** The glyphs' box: each is drawn in 16x16. */
export const GLYPH_BOX = 16;
/** One stroked glyph per state, so no state is told by colour alone. */
export const GLYPH: Record<GaugeState, string> = {
  watching: "M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3z", // open circle
  acting: "M8 13V3M3.5 7.5 8 3l4.5 4.5", // backup going in
  cut: "M6.2 10.4 12 3M9.8 10.4 4 3M7 12a2 2 0 1 1-4 0a2 2 0 1 1 4 0M13 12a2 2 0 1 1-4 0a2 2 0 1 1 4 0", // scissors
  saved: "M3 8.5 6.5 12 13 4.5", // check
  tooFast: "M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11M8 5v3l2 1.5", // clock
  unknown: "M5.5 6a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V11M8 13.5v.01", // question mark
  liquidated: "M4 4l8 8M12 4l-8 8", // cross
};

/** Shared shield geometry in a 200x200 viewBox: the logo and the gauge are the same drawing. */
export const SHIELD = {
  rim: 82, // the gauge draws the reserve on the rim
  rimWidth: 16,
  face: 52, // and the distance to liquidation on the inner ring
  faceWidth: 10, // the gauge's ring; the logo draws it lighter (logoFaceWidth) so it holds at 20px
  logoFaceWidth: 7,
  boss: 20, // scales with the position's size, by area
  bossMin: 6, // so a position at a few percent of its size still shows
  open: 20 / 360, // the rim's opening at 12 o'clock, where the index mark sits
  // The index mark: a triangle 16 wide (inside the opening's ~28px chord at r=82) from just above the rim (y 12)
  // down to just above the inner ring (y 42, face top edge is 100 - 52 - 5 = 43).
  mark: "M92 12h16l-8 30z",
  pulse: { gap: 12, width: 3 }, // the acting pulse ring sits this far outside the rim
  // At 24px and below the 20deg opening and the thin inner ring vanish and the mark reads as a bullseye, so the small
  // logo opens 40deg, thickens the rim, drops the inner ring and enlarges the mark (36 wide, y 2 to 48).
  small: { open: 40 / 360, rimWidth: 22, mark: "M82 2h36l-18 46z" },
} as const;

/** The logo switches to `SHIELD.small` at this rendered size and below. */
export const SMALL_LOGO_PX = 24;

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

/** The boss radius for a position at `size` of its opening size (0..1): area-true, so 18% looks like 18%. */
export const bossRadius = (size = 1) => Math.max(SHIELD.bossMin, SHIELD.boss * Math.sqrt(clamp01(size)));

/** A long's distance to liquidation with its units: "price 16% above liq $181". Never negative. */
export function gaugeReading(price: number, liq: number): string {
  return `price ${Math.round(Math.max(0, price / liq - 1) * 100)}% above liq $${Math.round(liq)}`;
}

/** `value` is the distance to liquidation, `reserve` the backup left and `size` the position left, all 0..1. */
export function gaugeLabel(value: number, reserve: number, state: GaugeState, size = 1): string {
  const sized = size < 1 ? `, size ${pct(size)}` : "";
  return `Talos gauge: ${pct(value)} from liquidation, reserve ${pct(reserve)}${sized}, ${STATE_WORD[state]}`;
}
