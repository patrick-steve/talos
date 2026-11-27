// Which story step is active, from the steps' positions: pure, so tests/unit/app-motion.test.ts loads it as is.

/** The index of the last top at or above `line`, or 0 when none has reached it yet (Scene 1 above the first step). */
export function activeIndex(tops: number[], line: number): number {
  let active = 0;
  tops.forEach((top, i) => {
    if (top <= line) active = i;
  });
  return active;
}

/** The index of the centre nearest `mid`: on phones, the step whose words sit in the middle of the band under the
 * pinned chart is the one the chart shows, so the picture and its words are on screen together. */
export function nearestIndex(centres: number[], mid: number): number {
  let best = 0;
  centres.forEach((c, i) => {
    if (Math.abs(c - mid) < Math.abs(centres[best] - mid)) best = i;
  });
  return best;
}
