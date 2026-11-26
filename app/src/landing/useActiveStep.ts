// The scroll driver: one IntersectionObserver over the story's [data-step] elements; the one crossing a thin band just
// below the middle of the viewport is the active step. No scroll listeners, no scroll library.
import { useEffect, useState, type RefObject } from "react";

// A thin band just below the pinned chart on phones (top 56%), near the middle on desktop.
const BAND = "-57% 0px -42% 0px";

export function useActiveStep(root: RefObject<HTMLElement | null>): number {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>("[data-step]");
    if (!els?.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.step));
      },
      { rootMargin: BAND },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [root]);
  return active;
}
