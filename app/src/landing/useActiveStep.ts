// The scroll driver. On desktop each step's words stick centred on the plot (landing.css), so a step takes over as its
// section reaches the middle of the screen, the moment its words settle there: the last [data-step] past that reading
// line, and Scene 1 above the first one. On phones the chart pins the top of the screen and the words scroll in the
// band under it, so the active step is the one whose words sit nearest the middle of that band: the chart never shows
// a scene whose words have already slid under it. A position read, not an "entered the band" event, so scrolling back
// to the top always lands on Scene 1. One passive scroll listener, read once per frame.
import { useEffect, useState, type RefObject } from "react";
import { activeIndex, nearestIndex } from "./active";

const wide = () => matchMedia("(min-width: 900px)").matches;

/** Desktop: how far down the viewport a step's section must rise to become active. */
const line = () => innerHeight * 0.5 + 2;

/** Phones: the middle of the free band, from the pinned chart's foot to the bottom of the screen. */
function bandMid(root: HTMLElement | null): number {
  const stage = root?.querySelector(".story-stage")?.getBoundingClientRect().bottom ?? innerHeight * 0.56;
  return (stage + innerHeight) / 2;
}

const copyOf = (el: HTMLElement) => (el.querySelector(".story-copy") as HTMLElement | null) ?? el;
const centre = (el: HTMLElement) => {
  const r = copyOf(el).getBoundingClientRect();
  return (r.top + r.bottom) / 2;
};

export function useActiveStep(root: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const els = root.current ? [...root.current.querySelectorAll<HTMLElement>("[data-step]")] : [];
    if (!els.length) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      setActive(
        wide()
          ? activeIndex(
              els.map((el) => el.getBoundingClientRect().top),
              line(),
            )
          : nearestIndex(els.map(centre), bandMid(root.current)),
      );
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

  /** Scrolls so step `i` becomes active: its section just past the line, or its words centred in the band. */
  const go = (i: number, smooth: boolean) => {
    const el = root.current?.querySelector<HTMLElement>(`[data-step="${i}"]`);
    if (!el) return;
    const y = wide()
      ? el.getBoundingClientRect().top + scrollY - line() + 24
      : centre(el) + scrollY - bandMid(root.current);
    scrollTo({ top: i === 0 ? 0 : Math.max(0, y), behavior: smooth ? "smooth" : "auto" });
  };
  return { active, scrolled, go };
}
