// The story's camera between steps: one requestAnimationFrame runner that plays the plan camera.ts makes for each beat
// (the wick accelerates, the liquidation holds then lands, the zoom out widens the x-scale before the days draw, the
// rewind zooms back in and sweeps a playhead left over a dimmed first run). Reduced motion jumps straight to the end
// frame, with nothing in between.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { clamp01 } from "../motion";
import { endOf, mix, plan, type Frame } from "./camera";
import type { StepState } from "./story";

export type { Frame } from "./camera";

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

export function useStoryClock(steps: StepState[], active: number, reduced: boolean): Frame {
  // The page opens drawing Scene 1 from its start.
  const [frame, setFrame] = useState<Frame>(() => ({ ...endOf(steps, active), now: steps[active].from }));
  const cur = useRef(frame);
  useEffect(() => {
    if (reduced) return;
    const phases = plan(steps, cur.current, active);
    let i = 0;
    let base = cur.current;
    let t0 = performance.now();
    let raf = 0;
    const tick = (n: number) => {
      // Zero-length phases apply at once; a long one runs until its time is up, then hands on.
      while (i < phases.length) {
        const p = phases[i];
        const k = p.dur > 0 ? clamp01((n - t0) / p.dur) : 1;
        cur.current = mix(base, p, k);
        if (k < 1) break;
        base = cur.current;
        t0 += p.dur;
        i++;
      }
      setFrame(cur.current);
      if (i < phases.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame((n) => {
      t0 = n;
      tick(n);
    });
    return () => cancelAnimationFrame(raf);
  }, [steps, active, reduced]);
  return reduced ? endOf(steps, active) : frame;
}
