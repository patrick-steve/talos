// Motion helpers shared by the story chart and the check: duration tokens read with their units, and the closed forms
// of the token curves. No DOM in the pure part, so tests/unit/app-motion.test.ts loads it as is.

/**
 * A CSS duration in milliseconds. The minifier rewrites `1400ms` as `1.4s` and `700ms` as `.7s`, so the unit must be
 * read: a bare parseFloat would turn 1.4 s into 1.4 ms and every tween would end in its first frame.
 */
export function parseDuration(value: string, fallback: number): number {
  const m = /^\s*(-?(?:\d+\.?\d*|\.\d+))\s*(ms|s)?\s*$/i.exec(value);
  if (!m) return fallback;
  const n = Number(m[1]) * (m[2]?.toLowerCase() === "s" ? 1000 : 1);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** An easing token from :root (a cubic-bezier string); the fallback when it is missing (tests, SSR). */
export function tokenEase(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** A duration token from :root, in ms; the fallback when it is missing or unreadable (tests, SSR). */
export function tokenMs(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  return parseDuration(getComputedStyle(document.documentElement).getPropertyValue(name), fallback);
}

export type Ease = (k: number) => number;

/** Closed forms of the tokens: --ease-out (quart out), --ease-draw (cubic out), --ease-in-out (cubic in-out). */
export const outQuart: Ease = (k) => 1 - (1 - k) ** 4;
export const outCubic: Ease = (k) => 1 - (1 - k) ** 3;
export const inOutCubic: Ease = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
export const linear: Ease = (k) => k;
/** The crash ease (TS only, no CSS token): the wick speeds up as it falls. A quarter linear so the clock still ticks from the first frame. */
export const inCrash: Ease = (k) => 0.25 * k + 0.75 * k ** 3;

export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const clamp01 = (k: number) => Math.min(1, Math.max(0, k));
