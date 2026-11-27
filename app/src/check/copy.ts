// Every word the address check shows, from 09-landing-v2 section 4 and 08 section 3 (outside this repo), with the
// numbers taken from the engine's constants. Rules (tested): "simulation" on every result, no em dash, never an address.
import { clock } from "../chart.js";
import { TAU_FAST_SECS } from "../../../sdk/src/alarm.js";
import { LAND_SECS, RESERVE_X, SHRINK_FRACTION, SLIP, TAKER } from "../../../sdk/src/lanes.js";
import {
  HORIZON_SECS,
  MAX_BASIS,
  MAX_FILLS,
  MAX_LIQUIDATIONS,
  WINDOW_DAYS,
  type Checked,
  type Replay,
  type Summary,
} from "../../../sdk/src/replay.js";

const hours = (s: number) => (s === 3600 ? "an hour" : `${s / 3600} hours`);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const bp = (x: number) => `${Math.round(x * 1e4)} bp`;
const times = (n: number) => (n === 1 ? "once" : `${n} times`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const t = (sec: number) => clock(sec);
const secs = (s: number) => (s < 120 ? `${s} s` : `${Math.round(s / 60)} min`);
/** Four significant digits, whole dollars from $1,000. */
export const usd = (p: number) =>
  `$${p >= 1000 ? Math.round(p).toLocaleString("en-US") : p.toPrecision(4).replace(/\.?0+$/, "")}`;
/** A margin the card can only estimate: cents under $10, whole dollars above ($1.04, $16, $1,250). */
export const about = (p: number) => `$${p < 10 ? p.toFixed(2) : Math.round(p).toLocaleString("en-US")}`;
const day = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

export const WINDOW = `in the last ${WINDOW_DAYS} days`;
/** The window actually read: shorter when the history hit the fill cap (`since`, ms of the oldest fill). */
const windowFrom = (since: number | null) => (since === null ? WINDOW : `since ${day(since)}`);
const TRANSFER = `about ${Math.round(TAU_FAST_SECS + 2)} s`; // fast CCTP p90 plus posting the price (lanes.ts LAND_SECS)

export const EXPLAINER = {
  intro: `We find each time this address was liquidated on Hyperliquid ${WINDOW}. For each one, we rewind to the hour before and play the real prices again, twice:`,
  steps: [
    [
      "Backup only.",
      `As if ${RESERVE_X}x that position's margin had been waiting in your Talos reserve and landed ${LAND_SECS} seconds after the alarm (deliberately slow).`,
    ],
    [
      "Backup, then cuts.",
      `The same, plus Talos's opt-in rule: once the backup is spent, close a quarter of the position each time the alarm fires again, at most once a minute.`,
    ],
  ],
  outro:
    "Then we tell you what happened in each replay. It's a simulation of your past, not a promise about your next trade.",
} as const;

export const LABEL = "Your Hyperliquid address";
export const PLACEHOLDER = "0x… your perps address";
export const INVALID = "That doesn't look like a Hyperliquid address. It starts with 0x and has 42 characters.";
export const FAILED = "We couldn't reach the public history just now. Try again, or see the Oct 10 sample.";
export const STEPS = [
  "Finding liquidations…",
  "Fetching the price path…",
  "Replaying backup only, then backup + cuts…",
];
export const SLOW = "Big history, still replaying. This is all read-only.";
export const found = (n: number) => `${plural(n, "liquidation")} found`;

export const EMPTY = {
  headline: (since: number | null) => `No liquidations found ${windowFrom(since)}. Nice.`,
  sub: "Here's what a Talos rescue looks like on a real crash instead.",
};
export const SAMPLE_LABEL = "Sample: Oct 10, 2025 crash, simulation, not your address";

export function summary(s: Summary, shown: number, foundTotal: number, since: number | null = null) {
  const kept = s.saved + s.cut;
  const avg = s.avgKept === null ? "" : `, at ${pct(s.avgKept)} of size on average`;
  const buckets = [
    `${s.saved} by the backup alone, at full size`,
    `${s.cut} only with the cuts${avg}`,
    `${s.tooFast} too fast for either`,
  ];
  // When all checked land in one bucket the headline and the glyphs already say it: no breakdown under them.
  const one = [s.saved, s.cut, s.tooFast].filter((n) => n === 0).length >= 2;
  const parts = [...(one ? [] : buckets), ...(s.unknown ? [`${s.unknown} couldn't check`] : [])];
  return {
    headline: s.checked
      ? `Talos would have kept ${kept} of your ${plural(s.checked, "liquidated position")} open.`
      : `We couldn't check ${shown === 1 ? "this liquidation" : `any of these ${shown} liquidations`}.`,
    sub: parts.length ? parts.join(" · ") : null,
    caveat: `Simulation · backup assumed ${RESERVE_X}x each position's margin`,
    cap:
      foundTotal > shown
        ? `Showing the newest ${MAX_LIQUIDATIONS} of ${foundTotal} liquidations found ${windowFrom(since)}.`
        : null,
  };
}

export function share(s: Summary | null) {
  if (!s)
    return "No liquidations on my Hyperliquid address. Talos showed me how it would have handled Oct 10 anyway (simulation). Check yours:";
  const kept = s.saved + s.cut;
  return `Talos replayed my last ${plural(s.checked, "Hyperliquid liquidation")}: ${kept} would have stayed open with a backup waiting in my Solana wallet (${s.saved} by the backup, ${s.cut} by the cuts, ${s.tooFast} too fast). Simulation, but it uses my real trades. Check yours:`;
}

const UNKNOWN: Record<Exclude<Replay, Checked>["why"], string> = {
  gap: "Price data for this moment was missing, so we left it out rather than guess.",
  noPair: "There's no public 1-second price for this market, so we left it out rather than guess.",
  basis: `The spot price we replay on was over ${pct(MAX_BASIS)} from the venue's price here, so we left it out rather than guess.`,
  fetch: "We couldn't load the price for this one just now, so we left it out rather than guess.",
  recent: `This was less than ${hours(HORIZON_SECS)} ago, and the replay needs the ${HORIZON_SECS / 60} minutes after it. Check again later.`,
};

const WORD = {
  saved: "Saved by the backup.",
  cut: "Saved by the cuts.",
  tooFast: "Too fast.",
  unknown: "Couldn't check.",
};

/** The card's header, outcome word, story, both replay rows and its caveat line. */
export function card(r: Replay, sample = false) {
  const { coin, side, time } = r.liq;
  const when = `liquidated ${day(time)}, ${t(Math.floor(time / 1000))} UTC`;
  if (r.outcome === "unknown")
    return {
      head: `${coin} ${side} · ${when}`,
      word: WORD.unknown,
      story: [UNKNOWN[r.why]],
      rows: [],
      same: false,
      caveat: null,
    };
  const real = Math.floor(time / 1000);
  const row = (liqAt: number | null, kept = 1) =>
    liqAt !== null ? `liquidated at ${t(liqAt)}` : kept < 1 ? `survived at ${pct(kept)} of size` : "survived";
  const cutsRow = r.outcome === "saved" && !r.cuts.length ? "not needed" : row(r.cutsLiq, r.kept);
  const lev = `${Math.round(r.leverage)}x`;
  return {
    head: sample
      ? `${coin} ${lev} ${side}, opened ${t(Math.floor(r.liq.openedAt! / 1000))} UTC · without a backup, liquidated ${t(real)}`
      : `${coin} ${side}, about ${lev} · ${when}`,
    word: WORD[r.outcome],
    story: sample
      ? [
          `Alarm ${t(r.alarm!)}, backup landed ${t(r.landed!)}. The backup landed about ${secs(real - r.landed!)} before the liquidation, and the position survived at full size.`,
        ]
      : story(r, real),
    rows: [
      ["Backup only", row(r.backupLiq)],
      ["Backup + cuts", cutsRow],
    ] as [string, string][],
    /** Both replays tell the same story (the backup alone was enough): the outcome word says it once. */
    same: r.outcome === "saved" && !r.cuts.length,
    caveat: sample
      ? `Simulation · ${RESERVE_X}x backup at alarm + ${LAND_SECS} s`
      : `Simulation · margin about ${about(r.margin)} · ${RESERVE_X}x backup at alarm + ${LAND_SECS} s`,
  };
}

function story(r: Checked, real: number): string[] {
  const k = r.cuts.length;
  if (r.outcome === "saved") {
    const lead = real - r.landed!;
    const before = lead > 0 ? `${secs(lead)} before your real liquidation` : "as your real liquidation hit";
    const sent =
      r.alarm === r.from
        ? `The position was already inside the alarm when the replay starts (${t(r.from)}), so the backup went at once and landed ${t(r.landed!)}.`
        : `Alarm ${t(r.alarm!)}, backup landed ${t(r.landed!)}, ${before}.`;
    return [
      `${sent} Your liquidation price would have moved to ${usd(r.liqAfter)}, and the price never got there.`,
      ...(k
        ? [
            `Talos also cut ${times(k)} here; looking back, the backup alone would have been enough. You'd have held ${pct(r.kept)} of size from ${t(r.cuts[0])}.`,
          ]
        : []),
    ];
  }
  if (r.outcome === "cut")
    return [
      `The backup landed in time (${t(r.landed!)}), but the price kept coming: backup alone would still have been liquidated at ${t(r.backupLiq!)}.`,
      `Talos cut ${times(k)}; you'd have stayed in at ${pct(r.kept)} of your size.`,
    ];
  const limit = "This is the honest limit.";
  if (r.fast === "outrun")
    return [
      `The backup landed at ${t(r.landed!)}, but the price went through the new line at ${t(r.backupLiq!)}, faster than one ${pct(SHRINK_FRACTION)} cut a minute could follow.`,
      limit,
    ];
  if (r.alarm === null)
    return [
      "The price jumped from outside the alarm to your liquidation within a second, before any alarm could fire.",
      limit,
    ];
  return [
    `From alarm (${t(r.alarm)}) to your liquidation took ${r.backupLiq! - r.alarm} s. A backup needs ${TRANSFER}; we allow ${LAND_SECS}. The cut only starts once the backup is spent, so it couldn't help either.`,
    limit,
  ];
}

export const NEXT = {
  title: "Want this on your next trade?",
  links: [
    ["Try a rescue in test mode", "./#test-mode"],
    ["Read how Talos works", "./#how-it-works"],
  ],
  small: "Talos is unaudited hackathon code and isn't live on mainnet yet.",
} as const;

export const METHOD = [
  `This check is a simulation. For each liquidation on the address ${WINDOW} (the newest ${MAX_LIQUIDATIONS}; the public history holds only the newest ${MAX_FILLS.toLocaleString("en-US")} trades, so for a very active address we read back only as far as those go), we take Binance spot 1-second prices from ${hours(HORIZON_SECS)} before it to ${hours(HORIZON_SECS)} after, scaled to match the venue's mark price at the liquidation second (the hour before that only warms up the alarm). We apply Talos's alarm rule, the same code the keeper runs, and assume a backup of ${RESERVE_X}x the position's margin landed ${LAND_SECS} s after the alarm, net of Circle's fees.`,
  `The address's history gives each position's size and the price it was liquidated at, but not its margin or leverage, so we work them out from the liquidation itself: at the size it was liquidated at, the margin it had ${hours(HORIZON_SECS)} before (or since it opened, if later, or just after the price last crossed the liquidation price, since the account must have held more margin then). That is why the card says "about".`,
  `"Saved" means the replay was not liquidated in the ${hours(HORIZON_SECS)} after the real liquidation; "saved by the cuts" means it was only avoided with the opt-in ${pct(SHRINK_FRACTION)} cuts. Cuts assume a ${pct(SHRINK_FRACTION)} reduce-only order filled at the 1-second close with ${bp(SLIP)} slippage and a ${(TAKER * 100).toFixed(3)}% fee; cross-margin accounts with several positions are treated one position at a time.`,
  `Limits: the backup size is assumed, not yours; real transfer times vary, and ours is the 90th percentile of the fast transfers we timed; drops from alarm to liquidation faster than ${TRANSFER} can't be saved; we don't model funding, other positions in a cross-margin account, keeper downtime or partial liquidations. Spot stands in for the venue's mark, so a wick only one venue had can't be replayed. A past result says nothing about the next crash.`,
];
