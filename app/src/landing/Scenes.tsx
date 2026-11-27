// Scenes 1-6: the price chart stays pinned while the steps' text scrolls past, and the active step drives it through
// the story's camera (useStoryClock): the draw-on, the accelerating wick, the liquidation, the zoom out to days, the
// rewind. The words are real text in reading order; each step carries the chart's summary for screen readers, and the
// chart announces each outcome as it is drawn. A rail of six scene marks shows where you are and jumps to a scene.
import { useEffect, useRef, useState, type RefObject } from "react";
import { PriceChart } from "../PriceChart";
import daily from "./sol-daily.json";
import data from "./story-data.json";
import { buildStory, endFrame, stamp, stepSummary } from "./story";
import { useActiveStep } from "./useActiveStep";
import { useReducedMotion, useStoryClock, type Frame } from "./useStoryClock";

function visitorZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC"; // no Intl time zone data: the story reads in UTC only
  }
}

const ZONE = visitorZone();
const STEPS = buildStory(data, daily, ZONE);
const GHOST = STEPS.find((s) => s.ghost)?.ghost;
/** The first step of each scene, for the rail. */
const SCENES = [...new Set(STEPS.map((s) => s.scene))].map((n) => STEPS.findIndex((s) => s.scene === n));

/** The plot's size in px, so the chart draws at true size: text, ticks and strokes never scale. */
function useBox(ref: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState({ w: 640, h: 420 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (width > 0 && height > 0) setBox({ w: Math.round(width), h: Math.round(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return box;
}

/** "Fri Oct 10 21:12:00": the day drops out on phones, the time stays. */
function Stamp({ at }: { at: string }) {
  const i = at.lastIndexOf(" ");
  return (
    <>
      <span className="story-day">{at.slice(0, i)} </span>
      {at.slice(i + 1)}
    </>
  );
}

type StageProps = { frame: Frame; active: number; reduced: boolean; go: (i: number) => void };

/** 0..1 over the last fifth of a step's draw: the "+$62 if you were still in" label fades in at 80% of the days. */
const late = (s: (typeof STEPS)[number], now: number) =>
  Math.min(1, Math.max(0, ((now - s.from) / (s.now - s.from || 1) - 0.8) / 0.2));

function Stage({ frame, active, reduced, go }: StageProps) {
  const plot = useRef<HTMLDivElement>(null);
  const { w, h } = useBox(plot);
  const s = STEPS[frame.shown];
  const now = frame.now;
  // Reduced motion: PriceChart draws everything it is given, so give it the step's end frame only.
  const data = reduced ? endFrame(s, now) : { points: s.points, marks: s.marks, lanes: s.lanes };
  const local = stamp(now, ZONE) !== stamp(now, "UTC");
  const scene = STEPS[active].scene;
  return (
    <div className="story-stage">
      <div className="story-head">
        <nav className="story-rail" aria-label="Scenes">
          {SCENES.map((first, i) => {
            const n = STEPS[first].scene;
            return (
              <button
                key={n}
                type="button"
                className="story-mark"
                data-state={n < scene ? "past" : n === scene ? "now" : "next"}
                aria-current={n === scene ? "step" : undefined}
                aria-label={`Scene ${n} of ${SCENES.length}`}
                onClick={() => go(first)}
              >
                <span aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
              </button>
            );
          })}
        </nav>
        <span className="story-clock" aria-hidden="true">
          <time>
            <Stamp at={stamp(now, "UTC")} /> UTC
          </time>
          {local && (
            <span>
              <Stamp at={stamp(now, ZONE)} /> your time
            </span>
          )}
        </span>
      </div>
      <div className="story-plot" ref={plot} style={{ opacity: frame.fade }}>
        <PriceChart
          width={w}
          height={h}
          axes
          {...data}
          now={now}
          xDomain={frame.x}
          yDomain={frame.y}
          knee={frame.knee}
          entry={s.entry}
          lossFrom={s.lossFrom}
          upside={s.upside && { ...s.upside, labelOpacity: reduced ? 1 : late(s, now) }}
          ghost={GHOST && { ...GHOST, opacity: frame.ghost }}
          playhead={frame.playhead}
          glide={frame.glide}
        />
      </div>
      <p className="caveat">{STEPS[active].caveat}</p>
    </div>
  );
}

export function Scenes() {
  const root = useRef<HTMLDivElement>(null);
  const { active, scrolled, go } = useActiveStep(root);
  const reduced = useReducedMotion();
  const frame = useStoryClock(STEPS, active, reduced);
  return (
    <div className="story" id="oct10" ref={root} data-scrolled={scrolled || undefined}>
      <Stage frame={frame} active={active} reduced={reduced} go={(i) => go(i, !reduced)} />
      <div className="story-steps">
        {STEPS.map((s, i) => (
          <section key={i} className="story-step" data-step={i} aria-current={i === active ? "step" : undefined}>
            <div className="story-copy">
              {s.lines.map(([kind, text], j) =>
                kind === "h" ? (
                  <h2 key={j}>{text}</h2>
                ) : (
                  <p key={j} className={kind === "n" ? "caveat" : kind === "k" ? "story-kicker" : undefined}>
                    {text}
                  </p>
                ),
              )}
              <p className="sr-status">{stepSummary(s)}</p>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
