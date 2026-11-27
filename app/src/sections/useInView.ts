// True once the element has scrolled a third into view, and stays true: a scene plays its entrance once. With reduced
// motion it is true from the start, so every scene renders its end frame.
import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "../landing/useStoryClock";

const THRESHOLD = 0.33;

export function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  const reduced = useReducedMotion();
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { threshold: THRESHOLD });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen || reduced] as const;
}
