// The scroll driver: the active step is the last [data-step] that has risen past a reading line, and Scene 1 above the
// first one. On desktop each step's words stick centred on the plot (landing.css), so a step takes over as its section
// reaches the middle of the screen, the moment its words settle there. On phones the chart pins the top of the screen,
// so the line sits just under the chart: a step stays active only while its words are readable below it. A position
// read, not an "entered the band" event, so scrolling back to the top always lands on Scene 1. One passive scroll
// listener, read once per frame.
import { useEffect, useState, type RefObject } from "react";
import { activeIndex } from "./active";

const wide = () => matchMedia("(min-width: 900px)").matches;

/** How far down the viewport a step must rise to become active. */
function line(root: HTMLElement | null): number {
  if (wide()) return innerHeight * 0.5 + 2;
  const stage = root?.querySelector(".story-stage")?.getBoundingClientRect().bottom ?? innerHeight * 0.6;
  return Math.min(innerHeight * 0.8, Math.max(innerHeight * 0.5, stage + 48));
}

/** Desktop measures the step's section (its words stick from there); phones measure its first line. */
const top = (el: HTMLElement) => (wide() ? el : (el.firstElementChild ?? el)).getBoundingClientRect().top;

export function useActiveStep(root: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const els = root.current ? [...root.current.querySelectorAll<HTMLElement>("[data-step]")] : [];
    if (!els.length) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      setActive(activeIndex(els.map(top), line(root.current)));
    };
    const onScroll = () => {
      if (scrollY > 0) setScrolled(true);
      if (!raf) raf = requestAnimationFrame(read);
    };
    read();
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onScroll);
    };
  }, [root]);

  /** Scrolls so step `i` becomes active: just past the reading line. */
  const go = (i: number, smooth: boolean) => {
    const el = root.current?.querySelector<HTMLElement>(`[data-step="${i}"]`);
    if (!el) return;
    const y = top(el) + scrollY - line(root.current) + 24;
    scrollTo({ top: i === 0 ? 0 : Math.max(0, y), behavior: smooth ? "smooth" : "auto" });
  };
  return { active, scrolled, go };
}
