// The story's camera between steps: one requestAnimationFrame runner that moves chart time, the x- and y-domains and a
// few one-off values (the rewind's ghost, the playhead, the liq line's glide) through a short plan of phases. Each beat
// has its own plan: the wick accelerates, the liquidation holds then lands, the zoom out widens the x-scale before the
// days draw, the rewind zooms back in and sweeps a playhead left over a dimmed first run. Reduced motion jumps straight
// to the end frame, with nothing in between.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fitY } from "../chart";
import { clamp01, inCrash, inOutCubic, lerp, outCubic, outQuart, tokenMs, type Ease } from "../motion";
import type { Point } from "../chart";
import { endFrame, type StepState } from "./story";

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

const GHOST = 0.3;
const NUM = ["now", "ghost", "glide", "fade"] as const;

/** The y-domain a step needs at `now`: the line so far, the liq levels and lanes reached, and the entry. */
export function fitStep(s: StepState, now: number): Range {
  const v = endFrame(s, now);
  const seen = (ps: Point[]) => ps.filter((p) => p.t >= s.domain[0]).map((p) => p.price); // only what the camera shows
  return fitY([
    ...seen(v.points),
    ...v.marks.liq.map((p) => p.price),
    ...v.lanes.flatMap((l) => seen(l.points)),
    ...(s.ghost?.points.map((p) => p.price) ?? []), // the first run stays in frame under the replay
    s.entry.price,
  ]);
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

type Phase = { dur: number; ease: Ease; to: Partial<Frame>; playhead?: boolean };

const dur = () => ({
  draw: tokenMs("--dur-draw", 1400),
  crash: tokenMs("--dur-crash", 2600),
  hold: tokenMs("--dur-hold", 150),
  punch: tokenMs("--dur-punch", 240),
  zoom: tokenMs("--dur-zoom", 1200),
  rewind: tokenMs("--dur-rewind", 700),
  beat: tokenMs("--dur-beat", 180),
  slow: tokenMs("--dur-slow", 600),
  fast: tokenMs("--dur-fast", 150),
});

const revealed = (s: StepState, now: number) => s.marks.liq.filter((p) => p.t <= now).length;
const night = (a: StepState["series"]) => a !== "act2";

/** The phases from frame `f` to step `i`'s end frame. */
export function plan(steps: StepState[], f: Frame, i: number, d = dur()): Phase[] {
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
      e?.kind === "liquidated" && f.now < e.t && e.t <= now && now - f.now <= 60
        ? // The liquidation: a held breath, then one sharp second.
          [
            { dur: d.hold, ease: outQuart, to: {} },
            { dur: d.punch, ease: outQuart, to },
          ]
        : t.scene === 2
          ? [{ dur: d.crash, ease: inCrash, to }] // the wick speeds up as it falls
          : [{ dur: d.draw, ease: outCubic, to }];
    return slide
      ? [{ dur: 0, ease: outQuart, to: { glide: 0 } }, ...draw, { dur: d.slow, ease: outQuart, to: { glide: 1 } }]
      : draw;
  }
  if (t.series === "days")
    // The zoom out: the night's x-scale widens to the days, then the days draw on.
    return [
      { dur: d.zoom * 0.6, ease: inOutCubic, to: { shown: i, x, knee, y } },
      { dur: d.draw, ease: outCubic, to: { now, ghost } },
    ];
  // The rewind: zoom back into the night as the days retract, then a playhead sweeps back over a dimmed first run.
  const nightEnd = Math.min(f.now, t.domain[1]);
  return [
    { dur: d.zoom * 0.5, ease: inOutCubic, to: { x, now: nightEnd, y: fitStep(from, nightEnd) } },
    { dur: d.rewind, ease: inOutCubic, playhead: true, to: { now, ghost, y } },
    { dur: 0, ease: outQuart, to: { shown: i } },
  ];
}

/** Act 2's climax as six beats: draw up to the cuts, close the camera in on them, then for each cut the line runs to it
 * and Talos's lane and the size bar step down together, one short ease-out each. */
function cutBeats(f: Frame, end: Frame, cuts: number[], d: ReturnType<typeof dur>): Phase[] {
  const { shown, x, y, knee, now } = end;
  const zoomed = x[0] !== f.x[0] || x[1] !== f.x[1];
  const lead = Math.max(f.now, Math.min(cuts[0] - 30, x[0] + (cuts[0] - x[0]) * 0.6));
  const out: Phase[] = [];
  if (lead > f.now) out.push({ dur: d.draw * 0.6, ease: outCubic, to: { shown, now: lead } });
  if (zoomed) out.push({ dur: d.zoom * 0.6, ease: inOutCubic, to: { shown, x, knee, y } });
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

function mix(a: Frame, p: Phase, k: number): Frame {
  const e = p.ease(k);
  const out: Frame = { ...a, shown: p.to.shown ?? a.shown, playhead: !!p.playhead && k < 1 };
  for (const n of NUM) if (p.to[n] !== undefined) out[n] = lerp(a[n], p.to[n]!, e);
  if (p.to.x) {
    const [k0, k1] = [kneeOf(a.x, a.knee), kneeOf(p.to.x, p.to.knee)];
    const kn: Range = [lerp(k0[0], k1[0], e), lerp(k0[1], k1[1], e)];
    out.knee = !p.to.knee && k >= 1 ? undefined : kn;
  }
  if (p.to.x) out.x = [lerp(a.x[0], p.to.x[0], e), lerp(a.x[1], p.to.x[1], e)];
  if (p.to.y) out.y = [lerp(a.y[0], p.to.y[0], e), lerp(a.y[1], p.to.y[1], e)];
  return out;
}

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
