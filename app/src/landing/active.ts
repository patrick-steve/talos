// Which story step is active, from the steps' positions: pure, so tests/unit/app-motion.test.ts loads it as is.

/** The index of the last top at or above `line`, or 0 when none has reached it yet (Scene 1 above the first step). */
export function activeIndex(tops: number[], line: number): number {
  let active = 0;
  tops.forEach((top, i) => {
    if (top <= line) active = i;
  });
  return active;
}
