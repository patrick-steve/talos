// The scroll driver: the active step is the last [data-step] whose first line has risen past a reading line (70% down
// on desktop, 80% on phones, where the chart pins the top half), and Scene 1 above the first one. A position read, not
// an "entered the band" event, so scrolling back to the top always lands on Scene 1, wherever the first step starts
// on a short screen. One passive scroll listener, read once per frame.
import { useEffect, useState, type RefObject } from "react";
import { activeIndex } from "./active";

/** How far down the viewport a step's first line must rise to become active. */
const line = () => innerHeight * (matchMedia("(min-width: 900px)").matches ? 0.7 : 0.8);
const top = (el: HTMLElement) => (el.firstElementChild ?? el).getBoundingClientRect().top;

export function useActiveStep(root: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const els = root.current ? [...root.current.querySelectorAll<HTMLElement>("[data-step]")] : [];
    if (!els.length) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      setActive(activeIndex(els.map(top), line()));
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

  /** Scrolls so step `i` becomes active: its first line just past the reading line. */
  const go = (i: number, smooth: boolean) => {
    const el = root.current?.querySelector<HTMLElement>(`[data-step="${i}"]`);
    if (!el) return;
    const y = top(el) + scrollY - line() + 24;
    scrollTo({ top: i === 0 ? 0 : Math.max(0, y), behavior: smooth ? "smooth" : "auto" });
  };
  return { active, scrolled, go };
}
