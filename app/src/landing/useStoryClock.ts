// The chart's clock between steps: a requestAnimationFrame tween of chart time from where it was to the step's end
// frame, forward over --dur-draw (draw-on), backward over --dur-rewind. Reduced motion jumps straight to the end frame.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { StepState } from "./story";

const REDUCED = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => {
  const m = matchMedia(REDUCED);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
export const useReducedMotion = () =>
  useSyncExternalStore(
    subscribe,
    () => matchMedia(REDUCED).matches,
    () => false,
  );

// The closed forms of the tokens' curves: --ease-draw is cubic out, --ease-in-out is cubic in-out.
const outCubic = (k: number) => 1 - (1 - k) ** 3;
const inOutCubic = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const ms = (token: string, fallback: number) =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue(token)) || fallback;

export function useStoryClock(step: StepState, reduced: boolean): number {
  const [shown, setShown] = useState({ series: step.series, t: step.from }); // the page opens drawing Scene 1
  const cur = useRef(shown);
  useEffect(() => {
    if (reduced) return;
    // Within a series the clock runs on from where it is; a new series starts at the step's `from`.
    const start = cur.current.series === step.series ? cur.current.t : step.from;
    const back = step.now < start;
    const dur = back ? ms("--dur-rewind", 700) : ms("--dur-draw", 1400);
    const ease = back ? inOutCubic : outCubic;
    const t0 = performance.now();
    let raf = 0;
    const tick = (n: number) => {
      const k = Math.min(1, (n - t0) / dur);
      cur.current = { series: step.series, t: start + (step.now - start) * ease(k) };
      setShown(cur.current);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [step, reduced]);
  if (reduced) return step.now;
  return shown.series === step.series ? shown.t : step.from;
}
