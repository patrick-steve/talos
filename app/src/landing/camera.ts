// The story's camera, pure: what the chart shows between steps as a short plan of phases (chart time, the x- and
// y-domains and a few one-off values: the rewind's ghost, the playhead, the liq line's glide), and how one phase mixes
// into the next. No DOM and no React, so tests/unit/landing-camera.test.ts loads it as is; useStoryClock runs it.
import { fitY, type Point } from "../chart.js";
import { inCrash, inOutCubic, lerp, outCubic, outQuart, tokenMs, type Ease } from "../motion.js";
import { endFrame, type StepState } from "./story.js";

type Range = [number, number];
/** What the chart draws this frame: `shown` is the step whose data and marks are drawn. */
export type Frame = {
  shown: number;
  now: number;
  x: Range;
  y: Range;
  /** Opacity of Scene 5's first run under the replay. */
  ghost: number;
  /** 0..1: the newest liquidation level (or Talos's lane step and the size bar, on a cut) sliding from the one before. */
  glide: number;
  /** The days view's knee (see kneeScale); none is the plain linear scale. */
  knee?: Range;
  /** The plot's opacity: a cut between nights fades out and back in. */
  fade: number;
  playhead: boolean;
};

export const GHOST = 0.3;
const NUM = ["now", "ghost", "glide", "fade"] as const;

/**
 * The y-domain a step needs at `now`. It frames the price (and the first run under a replay) with the entry, so the
 * wick always gets the plot's full height. The first liquidation level is framed too: the story is the price walking
 * down to it. A level the backup moved far below, and the part of Talos's lane its cuts take far under the price, are
 * not: the chart pins them to its bottom edge as a tag instead of squeezing the price into the top of the plot.
 */
export function fitStep(s: StepState, now: number): Range {
  const v = endFrame(s, now);
  const seen = (ps: Point[]) => ps.filter((p) => p.t >= s.domain[0]).map((p) => p.price); // only what the camera shows
  const price = [...seen(v.points), ...(s.ghost?.points.map((p) => p.price) ?? []), s.entry.price];
  const lo = Math.min(...price);
  const floor = lo - Math.max((Math.max(...price) - lo) * 0.3, 4);
  const liq = v.marks.liq.map((p) => p.price).filter((p, i) => i === 0 || p >= floor);
  // The other lanes are what Talos is compared with, so they stay in frame; Talos's own line may leave by the floor.
  const lanes = v.lanes.flatMap((l) => seen(l.points).map((p) => (l.id === "talos" ? Math.max(p, floor) : p)));
  return fitY([...price, ...liq, ...lanes]);
}

/** The step's end frame, which reduced motion shows at once and every plan ends on. */
export function endOf(steps: StepState[], i: number): Frame {
  const s = steps[i];
  return {
    shown: i,
    now: s.now,
    x: s.domain,
    knee: s.knee,
    y: fitStep(s, s.now),
    ghost: s.ghost ? GHOST : 0,
    glide: 1,
    fade: 1,
    playhead: false,
  };
}

export type Phase = { dur: number; ease: Ease; to: Partial<Frame>; playhead?: boolean };

export const dur = () => ({
  draw: tokenMs("--dur-draw", 1400),
  crash: tokenMs("--dur-crash", 2600),
  hold: tokenMs("--dur-hold", 150),
  punch: tokenMs("--dur-punch", 240),
  zoom: tokenMs("--dur-zoom", 1200),
  rewind: tokenMs("--dur-rewind", 700),
  beat: tokenMs("--dur-beat", 180),
  glide: tokenMs("--dur-glide", 400),
  slow: tokenMs("--dur-slow", 600),
  fast: tokenMs("--dur-fast", 150),
});
type Durs = ReturnType<typeof dur>;

const revealed = (s: StepState, now: number) => s.marks.liq.filter((p) => p.t <= now).length;
const night = (a: StepState["series"]) => a !== "act2";

// Shares of a duration token, named so the choreography is tuned in one place.
/** The zoom out to the days: the share of --dur-zoom the x-scale takes before the days draw on. */
const ZOOM_OUT_SHARE = 0.6;
/** The rewind: the share of --dur-zoom spent zooming back into the night. */
const REWIND_ZOOM_SHARE = 0.5;
/** Act 2: the share of --dur-zoom the camera takes to close in on the cuts. */
const CUT_ZOOM_SHARE = 0.8;
/** Act 2 without a zoom: the share of --dur-draw the line takes to reach the cuts' lead-in. */
const CUT_LEAD_SHARE = 0.6;
/** The lead-in stops this many chart seconds before the first cut, or this share of the way there, whichever is first. */
const CUT_LEAD_S = 30;
const CUT_LEAD_FRACTION = 0.6;
/** A liquidation drawn in at most this many chart seconds gets the held breath and the punch. */
const PUNCH_SPAN_S = 60;

/**
 * The phases from frame `f` to step `i`'s end frame. The plan always ends exactly on endOf(steps, i), even when `f` is
 * partway through another plan (a scroll interrupting a cut's fade or the backup's glide): its last timed phase also
 * brings the fade and the glide home, and a final instant phase snaps every field to the end frame.
 */
export function plan(steps: StepState[], f: Frame, i: number, d: Durs = dur()): Phase[] {
  const end = endOf(steps, i);
  const phases = phasesTo(steps, f, i, d);
  const last = phases.map((p) => p.dur > 0).lastIndexOf(true);
  if (last >= 0) {
    const p = phases[last];
    phases[last] = { ...p, to: { fade: 1, glide: 1, ...p.to } };
  }
  const to: Partial<Frame> = { ...end };
  delete to.playhead;
  phases.push({ dur: 0, ease: outQuart, to });
  return phases;
}

function phasesTo(steps: StepState[], f: Frame, i: number, d: Durs): Phase[] {
  const from = steps[f.shown];
  const t = steps[i];
  const end = endOf(steps, i);
  const { now, x, y, ghost, knee } = end;
  if (night(from.series) !== night(t.series))
    // Another night: fade out, cut to the new series' start, draw it on as it fades back in.
    return [
      { dur: d.fast, ease: outQuart, to: { fade: 0 } },
      { dur: 0, ease: outQuart, to: { shown: i, now: t.from, x, knee, y, ghost: 0, glide: 1 } },
      { dur: d.draw, ease: outCubic, to: { now, fade: 1, ghost } },
    ];
  if (from.series === t.series) {
    if (now < f.now)
      return [{ dur: d.rewind, ease: outQuart, playhead: true, to: { shown: i, now, x, knee, y, ghost } }];
    const to = { shown: i, now, x, knee, y, ghost };
    const cuts = (t.marks.cuts ?? []).filter((c) => c > f.now && c <= now);
    if (cuts.length > 1) return cutBeats(f, end, cuts, d);
    const e = t.marks.end;
    const slide = revealed(t, now) > revealed(t, f.now) && t.marks.liq.length > 1;
    const draw: Phase[] =
      e?.kind === "liquidated" && f.now < e.t && e.t <= now && now - f.now <= PUNCH_SPAN_S
        ? // The liquidation: a held breath, then one sharp second.
          [
            { dur: d.hold, ease: outQuart, to: {} },
            { dur: d.punch, ease: outQuart, to },
          ]
        : t.scene === 2
          ? [{ dur: d.crash, ease: inCrash, to }] // the wick speeds up as it falls
          : [{ dur: d.draw, ease: outCubic, to }];
    // The backup lands, then the liq line glides down (its tag counting down) in one short ease-out.
    return slide
      ? [{ dur: 0, ease: outQuart, to: { glide: 0 } }, ...draw, { dur: d.glide, ease: outQuart, to: { glide: 1 } }]
      : draw;
  }
  if (t.series === "days")
    // The zoom out: the night's x-scale widens to the days, then the days draw on.
    return [
      { dur: d.zoom * ZOOM_OUT_SHARE, ease: inOutCubic, to: { shown: i, x, knee, y } },
      { dur: d.draw, ease: outCubic, to: { now, ghost } },
    ];
  // The rewind: zoom back into the night as the days retract, then a playhead sweeps back over a dimmed first run.
  const nightEnd = Math.min(f.now, t.domain[1]);
  return [
    { dur: d.zoom * REWIND_ZOOM_SHARE, ease: inOutCubic, to: { x, now: nightEnd, y: fitStep(from, nightEnd) } },
    { dur: d.rewind, ease: inOutCubic, playhead: true, to: { now, ghost, y } },
    { dur: 0, ease: outQuart, to: { shown: i } },
  ];
}

/** Act 2's climax: the camera closes in on the cuts while the line keeps drawing towards them (the head never stops
 * or steps back), then for each cut the line runs to it and Talos's lane and the size bar step down together. */
function cutBeats(f: Frame, end: Frame, cuts: number[], d: Durs): Phase[] {
  const { shown, x, y, knee, now } = end;
  const zoomed = x[0] !== f.x[0] || x[1] !== f.x[1];
  const lead = Math.max(f.now, Math.min(cuts[0] - CUT_LEAD_S, x[0] + (cuts[0] - x[0]) * CUT_LEAD_FRACTION));
  const out: Phase[] = [];
  if (zoomed) out.push({ dur: d.zoom * CUT_ZOOM_SHARE, ease: inOutCubic, to: { shown, now: lead, x, knee, y } });
  else if (lead > f.now) out.push({ dur: d.draw * CUT_LEAD_SHARE, ease: outCubic, to: { shown, now: lead } });
  for (const c of cuts)
    out.push(
      { dur: d.beat, ease: outCubic, to: { shown, now: c } },
      { dur: 0, ease: outQuart, to: { glide: 0 } },
      { dur: d.fast, ease: outQuart, to: { glide: 1 } },
    );
  if (now > cuts[cuts.length - 1]) out.push({ dur: d.slow, ease: outCubic, to: { shown, now, y } });
  else out.push({ dur: 0, ease: outQuart, to: { shown, now, x, knee, y } });
  return out;
}

/** A frame without a knee is linear: the same as a knee at its domain's end. */
const kneeOf = (x: Range, knee?: Range): Range => knee ?? [x[1], 1];

/** Frame `a` moved `k` (0..1, linear time) of the way through phase `p`. */
export function mix(a: Frame, p: Phase, k: number): Frame {
  const e = p.ease(k);
  // At the phase's end the target itself, not a lerp that can miss it by a rounding error.
  const at = (from: number, to: number) => (e === 1 ? to : lerp(from, to, e));
  const out: Frame = { ...a, shown: p.to.shown ?? a.shown, playhead: !!p.playhead && k < 1 };
  for (const n of NUM) if (p.to[n] !== undefined) out[n] = at(a[n], p.to[n]!);
  if (p.to.x) {
    const [k0, k1] = [kneeOf(a.x, a.knee), kneeOf(p.to.x, p.to.knee)];
    out.knee = !p.to.knee && k >= 1 ? undefined : [at(k0[0], k1[0]), at(k0[1], k1[1])];
    out.x = [at(a.x[0], p.to.x[0]), at(a.x[1], p.to.x[1])];
  }
  if (p.to.y) out.y = [at(a.y[0], p.to.y[0]), at(a.y[1], p.to.y[1])];
  return out;
}

/** Every frame of a plan from `f`, sampled `per` times a phase: what the runner draws, for tests. */
export function frames(f: Frame, phases: Phase[], per = 12): Frame[] {
  const out: Frame[] = [];
  let base = f;
  for (const p of phases) {
    const n = p.dur > 0 ? per : 1;
    for (let j = 1; j <= n; j++) out.push(mix(base, p, j / n));
    base = out[out.length - 1];
  }
  return out;
}
