// The landing story's model: the steps of scenes 1-6, what the chart shows at each (the scene-state reducer), the
// arithmetic the copy quotes and the time labels. Pure, no DOM: tests/unit/landing-story.test.ts loads it as is.
import { chartLabel, clock, priceAt, reveal, type End, type Lane, type Marks, type Point } from "../chart.js";

type Ev = { t: number; kind: string; price: number };
type Act = { entry: number; entryPrice: number; lev: number; points: number[][]; events: Record<LaneId, Ev[]> };
type LaneId = "none" | "static" | "talos";
/** The sim constants the arithmetic needs, copied from sim/lanes.ts by sim/landing-data.ts. */
export type Sim = {
  notional: number;
  reserveX: number;
  maint: number;
  cctpFastFee: number;
  forwardFeeUsdc: number;
  taker: number;
  slip: number;
  shrinkFraction: number;
};
export type StoryData = { sim: Sim; act1: Act; act2: Act };
export type Daily = { source: string; days: { date: string; close: number; low: number }[] };

/** A long's liquidation price, as sim/lanes.ts: equity m + q (p - P0) meets maintenance q p mm. */
export function liqPrice(entry: number, notional: number, margin: number, maint: number): number {
  const q = notional / entry;
  return (q * entry - margin) / (q * (1 - maint));
}

/** What reaches the margin: the reserve (reserveX x margin) less the CCTP fast fee and the forwarder fee. */
const landedBackup = (sim: Sim, margin: number) => sim.reserveX * margin * (1 - sim.cctpFastFee) - sim.forwardFeeUsdc;

/** A long's profit at `price`, before fees and funding. */
export const pnlAt = (entry: number, notional: number, price: number) => (notional / entry) * (price - entry);

/** Act 2's Talos liquidation line: the backup lands, then each 25% cut realizes its part (sim/lanes.ts costs). */
function cutLine(act: Act, sim: Sim): { line: Point[]; left: number } {
  const P0 = act.entryPrice;
  let q = sim.notional / P0;
  let m = sim.notional / act.lev;
  const liq = () => cents(liqPrice(P0, q * P0, m, sim.maint));
  const line: Point[] = [{ t: act.entry, price: liq() }];
  for (const e of act.events.talos) {
    if (e.kind === "rescue_landed") m += landedBackup(sim, sim.notional / act.lev);
    else if (e.kind === "shrink_25") {
      const qc = sim.shrinkFraction * q;
      m += qc * (e.price * (1 - sim.slip) - P0) - sim.taker * qc * e.price;
      q -= qc;
    } else continue;
    line.push({ t: e.t, price: line[line.length - 1].price }, { t: e.t, price: liq() });
  }
  return { line, left: (q * P0) / sim.notional };
}

const cents = (p: number) => Math.round(p * 100) / 100;
/** A daily candle's close: 23:59:59 UTC on its date. */
const closeAt = (date: string) => Date.parse(date) / 1000 + 86_399;
const pts = (a: Act): Point[] => a.points.map(([t, price]) => ({ t, price }));
function at(a: Act, lane: LaneId, kind: string): number {
  const e = a.events[lane].find((v) => v.kind === kind);
  if (!e) throw new Error(`story data: no ${kind} on ${lane}`);
  return e.t;
}

/** Everything the copy quotes, computed from the data. */
export function facts(d: StoryData, daily: Daily) {
  const { sim, act1, act2 } = d;
  const margin = sim.notional / act1.lev;
  const monday = daily.days[daily.days.length - 1];
  const cuts = act2.events.talos.filter((e) => e.kind === "shrink_25").map((e) => e.t);
  const parkedAt = at(act2, "static", "liquidated");
  return {
    margin,
    liqBefore: liqPrice(act1.entryPrice, sim.notional, margin, sim.maint),
    liqAfter: liqPrice(act1.entryPrice, sim.notional, margin + landedBackup(sim, margin), sim.maint),
    alarm: at(act1, "talos", "alarm_rescue_sent"),
    landed: at(act1, "talos", "rescue_landed"),
    liquidated: at(act1, "none", "liquidated"),
    monday: { ...monday, t: closeAt(monday.date) },
    pnl: pnlAt(act1.entryPrice, sim.notional, monday.close),
    act2: {
      alarm: at(act2, "talos", "alarm_rescue_sent"),
      landed: at(act2, "talos", "rescue_landed"),
      noneAt: at(act2, "none", "liquidated"),
      parkedAt,
      cuts,
      cutsBeforeParked: cuts.filter((t) => t <= parkedAt).length,
      ...cutLine(act2, sim),
    },
  };
}

// Times: the story is told in UTC ("9:14:21 p.m."), and the visitor sees the same moment in their own zone.
function parts(t: number, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
  return Object.fromEntries(f.formatToParts(new Date(t * 1000)).map((p) => [p.type, p.value]));
}

/** "9:14:21 p.m." (seconds only when they are not :00). */
export function hm(t: number, timeZone = "UTC"): string {
  const p = parts(t, timeZone);
  const h = Number(p.hour);
  return `${h % 12 || 12}:${p.minute}${t % 60 ? `:${p.second}` : ""} ${h < 12 ? "a.m." : "p.m."}`;
}

/** "9:00 p.m. UTC (Sat 2:30 a.m. your time)"; just UTC when the visitor's clock reads the same. */
export function timeLabel(t: number, timeZone: string): string {
  const [u, z] = [parts(t, "UTC"), parts(t, timeZone)];
  if (u.hour === z.hour && u.minute === z.minute && u.weekday === z.weekday) return `${hm(t)} UTC`;
  return `${hm(t)} UTC (${z.weekday === u.weekday ? "" : `${z.weekday} `}${hm(t, timeZone)} your time)`;
}

/** The stage clock, mono and 24 h: "Fri Oct 10 21:14:21". */
export function stamp(t: number, timeZone: string): string {
  const md = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(new Date(t * 1000));
  return `${parts(t, timeZone).weekday} ${md} ${clock(t, timeZone)}`;
}

/** A UTC date in the story's words: "Friday, Oct 10, 2025", "Monday", "Oct 13". */
const date = (t: number, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(new Date(t * 1000));
const LONG = { weekday: "long", month: "short", day: "numeric" } as const;

const usd = (n: number, dp = 0) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
/** "9:00:53 to 9:25:16 p.m.": the half of the day said once when both ends share it. */
function span(a: number, b: number): string {
  const [x, y] = [hm(a), hm(b)];
  return x.slice(-4) === y.slice(-4) ? `${x.slice(0, -5)} to ${y}` : `${x} to ${y}`;
}
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const word = (n: number) => WORDS[n] ?? String(n);
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** A line of a step's text: "k" the step's mono time kicker, "h" its display line, "p" a sentence, "n" a number with
 * its caveat, in mono. Every step opens on a kicker and carries one display line, so the six scenes share one rhythm. */
export type Line = ["k" | "h" | "p" | "n", string];
export type Series = "act1" | "days" | "act2";
export type StepState = {
  scene: number;
  series: Series;
  points: Point[];
  marks: Marks;
  lanes: Lane[];
  /** The chart's time at this step's end frame, and where its draw starts when the series changes. */
  now: number;
  from: number;
  lines: Line[];
  caveat: string;
  /** The series' time span (the chart's x-domain) and the position's entry, drawn as a faint line with its tag. */
  domain: [number, number];
  entry: { price: number; label: string };
  /** Scene 5 replays the night over its first run, kept dim: the line and where it was liquidated. */
  ghost?: { points: Point[]; end: End };
  /** The days view's knee: the night (up to `knee[0]`) keeps `knee[1]` of the width, so the wick never collapses. */
  knee?: [number, number];
  /** The days view's band over the entry from `from` on: sand for "if you were still in", green once you are. */
  upside?: { from: number; tone: "sand" | "open"; label?: string };
  /** Where the loss band under the entry starts: the minute the wick starts. */
  lossFrom: number;
};

/** The share of the days view's width the night keeps. */
export const NIGHT_SHARE = 0.17;

/** The steps of scenes 1-6, in order: the only place scene logic lives. */
export function buildStory(d: StoryData, daily: Daily, zone: string): StepState[] {
  const f = facts(d, daily);
  const { sim, act1, act2 } = d;
  const a1 = pts(act1);
  const a2 = pts(act2);
  const end1 = a1[a1.length - 1].t;
  const end2 = a2[a2.length - 1].t;
  // Days: the night's line, then each day's close at 23:59:59 UTC.
  const days = [...a1, ...daily.days.map((v) => ({ t: closeAt(v.date), price: v.close })).filter((p) => p.t > end1)];
  const brk = Math.floor(f.alarm / 60) * 60; // the minute the wick starts
  const before = cents(f.liqBefore);
  const bare: Marks = { liq: [{ t: act1.entry, price: before }], end: { t: f.liquidated, kind: "liquidated" } };
  const talos = (end: End): Marks => ({
    liq: [
      { t: act1.entry, price: before },
      { t: f.landed, price: cents(f.liqAfter) },
    ],
    alarm: f.alarm,
    backup: { from: f.alarm, to: f.landed },
    end,
  });
  const flat = (price: number, to: number): Point[] => [
    { t: act2.entry, price: cents(price) },
    { t: to, price: cents(price) },
  ];
  const m2 = sim.notional / act2.lev;
  const leftPct = Math.round(f.act2.left * 100);
  const lanes: Lane[] = [
    {
      id: "none",
      label: "no backup",
      points: flat(liqPrice(act2.entryPrice, sim.notional, m2, sim.maint), f.act2.noneAt),
      end: { t: f.act2.noneAt, kind: "liquidated" },
    },
    {
      id: "parked",
      label: `${1 + sim.reserveX}x margin parked`,
      points: flat(liqPrice(act2.entryPrice, sim.notional, m2 * (1 + sim.reserveX), sim.maint), f.act2.parkedAt),
      end: { t: f.act2.parkedAt, kind: "liquidated" },
    },
    {
      id: "talos",
      label: "Talos",
      points: [...f.act2.line, { t: end2, price: f.act2.line[f.act2.line.length - 1].price }],
      end: { t: end2, kind: "open", note: `${leftPct}% of size` },
    },
  ];
  const sim1 = `simulation: a ${usd(sim.notional)} ${act1.lev}x SOL long on real Binance prices`;
  const sim2 = `simulation: a ${usd(sim.notional)} ${act2.lev}x SOL long on real Binance prices, cuts opt-in`;
  const act2Marks: Marks = {
    liq: [],
    alarm: f.act2.alarm,
    backup: { from: f.act2.alarm, to: f.act2.landed },
    cuts: f.act2.cuts,
  };
  // Act 2's climax: the camera closes in on the half hour of cuts, so each one gets room.
  const zoomAt = f.act2.cuts[0] - 60;
  const zoom: [number, number] = [f.act2.cuts[0] - 6 * 60, end2 + 60];
  const step = (scene: number, series: Series, marks: Marks, now: number, lines: Line[], extra = {}): StepState => {
    const points = series === "act1" ? a1 : series === "days" ? days : a2;
    const caveat = series === "act2" ? sim2 : series === "days" ? `${sim1}; daily closes` : sim1;
    const act = series === "act2" ? act2 : act1;
    return {
      domain: series === "act2" && now > zoomAt ? zoom : [points[0].t, points[points.length - 1].t],
      knee: series === "days" ? [end1, NIGHT_SHARE] : undefined,
      lossFrom: brk,
      entry: { price: act.entryPrice, label: `you, ${act.lev}x long` },
      ghost: scene === 5 ? { points: a1, end: { t: f.liquidated, kind: "liquidated" } } : undefined,
      scene,
      series,
      points,
      marks,
      lanes: series === "act2" ? lanes : [],
      now,
      from: points[0].t,
      lines,
      caveat,
      ...extra,
    };
  };
  const pct = `${sim.shrinkFraction * 100}%`;
  const slide = `liq ${usd(f.liqBefore, 1)} → ${usd(f.liqAfter, 1)}`;
  const up = `+${usd(f.pnl)} on ${usd(sim.notional)} at the ${date(f.monday.t, { month: "short", day: "numeric" })} close`;
  const above = f.monday.close > act1.entryPrice;
  const rescued = talos({ t: f.liquidated, kind: "open", note: "full size" });
  return [
    step(1, "act1", bare, brk, [
      ["k", `${date(act1.entry, { ...LONG, year: "numeric" })}, ${timeLabel(act1.entry, zone)}`],
      ["h", "Imagine you were right about a trade."],
      ["p", `You go long SOL. ${act1.lev}x. ${usd(sim.notional)}.`],
    ]),
    step(2, "act1", bare, f.liquidated - 1, [
      ["k", hm(brk)],
      ["p", "Something breaks."],
      ["h", "SOL falls $20 in minutes, but you're asleep."],
    ]),
    step(3, "act1", bare, f.liquidated, [
      ["k", hm(f.liquidated)],
      ["h", `Liquidated. Your ${usd(f.margin)} is gone.`],
    ]),
    step(
      4,
      "days",
      bare,
      f.monday.t,
      [
        ["k", `${date(f.monday.t, LONG)}, daily close`],
        ["p", `SOL closes at ${usd(f.monday.close, 2)}. ${above ? "Above your entry." : "Below your entry."}`],
        ["h", "You were right, but it didn't matter."],
      ],
      {
        from: f.liquidated,
        upside: { from: end1, tone: "sand", label: `+${usd(f.pnl)} if you were still in (our arithmetic)` },
      },
    ),
    step(
      5,
      "act1",
      rescued,
      brk,
      [
        ["k", `Rewind to ${hm(brk)}`],
        ["h", "Let's run it back, but now with Talos."],
      ],
      { from: end1 },
    ),
    step(5, "act1", rescued, f.alarm, [
      ["k", hm(f.alarm)],
      ["h", "Price nears your liquidation."],
    ]),
    step(5, "act1", rescued, f.landed, [
      ["k", hm(f.landed)],
      ["h", "Backup lands from your own Solana wallet."],
      ["p", "Liquidation line drops."],
      ["n", `${slide} (our arithmetic)`],
    ]),
    // The time is when you'd have been liquidated; the frame runs to the night's end, past its low.
    step(5, "act1", rescued, end1, [
      ["k", hm(f.liquidated)],
      ["h", "The wick passes."],
    ]),
    step(
      5,
      "days",
      talos({ t: f.monday.t, kind: "open", note: `up ${usd(f.pnl)}` }),
      f.monday.t,
      [
        ["k", `${date(f.monday.t, LONG)}, daily close`],
        ["h", `${date(f.monday.t, { weekday: "long" })}: you're up about ${usd(f.pnl)}.`],
        ["n", `${up}: our arithmetic, before fees and funding`],
      ],
      { from: end1, upside: { from: end1, tone: "open" } },
    ),
    step(6, "act2", act2Marks, f.act2.alarm - 60, [
      ["k", hm(act2.entry)],
      ["h", "Some nights, money isn't enough."],
      ["p", `${act2.lev}x long, the full crash.`],
    ]),
    step(6, "act2", act2Marks, f.act2.noneAt, [
      ["k", hm(f.act2.landed)],
      ["h", "Backup lands. Price keeps going."],
    ]),
    step(6, "act2", act2Marks, f.act2.cuts[f.act2.cuts.length - 1], [
      ["k", span(f.act2.cuts[0], f.act2.cuts[f.act2.cuts.length - 1])],
      ["h", `Talos cuts ${pct}. Then again. ${cap(word(f.act2.cuts.length))} times.`],
      [
        "p",
        `Parked margin dies ${f.act2.parkedAt - f.act2.cuts[f.act2.cutsBeforeParked - 1]} s after cut ${word(f.act2.cutsBeforeParked)}.`,
      ],
    ]),
    step(6, "act2", act2Marks, end2, [
      ["k", hm(end2)],
      ["p", `Talos: still open. ${leftPct}% of the size.`],
      ["h", "Smaller, not zero."],
    ]),
  ];
}

/** What a step's end frame shows, cut at `now`: lanes and the backup path end there too. Reduced motion draws this. */
export function endFrame(s: StepState, now = s.now) {
  const v = reveal(now, s.points, s.marks, s.lanes);
  // A step at exactly `now` is kept: the frame that lands on a cut shows Talos's lane at its new level.
  const upTo = (ps: Point[]) => {
    if (ps[ps.length - 1].t <= now) return ps;
    const kept = ps.filter((p) => p.t <= now);
    return kept.length && kept[kept.length - 1].t === now ? kept : [...kept, { t: now, price: priceAt(ps, now) }];
  };
  const b = s.marks.backup;
  return {
    points: v.points,
    marks: { ...v.marks, backup: b && b.from < now ? { from: b.from, to: Math.min(now, b.to) } : undefined },
    lanes: v.lanes.filter((l) => l.points[0].t <= now).map((l) => ({ ...l, points: upTo(l.points) })),
  };
}

/** The chart's text for a step, read in order with the step's words. */
export function stepSummary(s: StepState): string {
  const v = endFrame(s);
  const md = (t: number) => date(t, { month: "short", day: "numeric" });
  const span = s.series === "days" ? ` from ${md(s.points[0].t)} to ${md(s.now)}` : ""; // the label's clock is HH:MM
  return `Chart, ${s.caveat}${span}: ${chartLabel(v.points, v.marks, v.lanes)}.`;
}
