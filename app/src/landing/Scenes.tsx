// Scenes 1-6: the price chart stays pinned while the steps' text scrolls past, and the active step drives it (draw-on,
// the clock, the zoom out to days, the rewind). The words are real text in reading order; each step carries the
// chart's summary for screen readers, and the chart announces each outcome as it is drawn.
import { useRef } from "react";
import { PriceChart } from "../PriceChart";
import daily from "./sol-daily.json";
import data from "./story-data.json";
import { buildStory, endFrame, stamp, stepSummary, type StepState } from "./story";
import { useActiveStep } from "./useActiveStep";
import { useReducedMotion, useStoryClock } from "./useStoryClock";

function visitorZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC"; // no Intl time zone data: the story reads in UTC only
  }
}

const ZONE = visitorZone();
const STEPS = buildStory(data, daily, ZONE);

function Stage({ step, now, reduced }: { step: StepState; now: number; reduced: boolean }) {
  const v = endFrame(step, now);
  const [t0, t1] = [step.points[0].t, step.points[step.points.length - 1].t];
  // Reduced motion: PriceChart draws everything it is given, so give it the step's end frame only.
  const chart = reduced
    ? v
    : { points: step.points, marks: step.marks, lanes: step.lanes, progress: (now - t0) / (t1 - t0) };
  const liq = v.marks.liq.map((p) => `$${p.price.toFixed(1)}`).join(" → ");
  const local = stamp(now, ZONE) !== stamp(now, "UTC");
  return (
    <div className="story-stage">
      <div className="story-head" aria-hidden="true">
        <span className="story-liq">{liq && `liq ${liq}`}</span>
        <span className="story-clock">
          <time>{stamp(now, "UTC")} UTC</time>
          {local && <span>{stamp(now, ZONE)} your time</span>}
        </span>
      </div>
      <PriceChart width={640} height={360} {...chart} />
      <p className="caveat">{step.caveat}</p>
    </div>
  );
}

export function Scenes() {
  const root = useRef<HTMLDivElement>(null);
  const active = useActiveStep(root);
  const reduced = useReducedMotion();
  const step = STEPS[active];
  const now = useStoryClock(step, reduced);
  return (
    <div className="story" ref={root}>
      <Stage step={step} now={now} reduced={reduced} />
      <div className="story-steps">
        {STEPS.map((s, i) => (
          <section key={i} className="story-step" data-step={i} aria-current={i === active ? "step" : undefined}>
            {s.lines.map(([kind, text], j) =>
              kind === "h" ? (
                <h2 key={j}>{text}</h2>
              ) : (
                <p key={j} className={kind === "n" ? "caveat" : undefined}>
                  {text}
                </p>
              ),
            )}
            <p className="sr-status">{stepSummary(s)}</p>
          </section>
        ))}
      </div>
    </div>
  );
}
