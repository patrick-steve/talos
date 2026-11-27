// The Talos terminal (/sandbox) as a pure reducer over the keeper's event stream (keeper/src/events.ts): the position
// and its recent prices from ticks, the backup from `backup` snapshots, the rescue moment from alarm to the last cut,
// and a readable log of the steps. A stop is reached only by its own event, never by a timer.

/** One event as the keeper sends it; bigints arrive as strings. */
export interface KeeperEvent {
  type: string;
  t: number;
  [k: string]: unknown;
}

export interface Cut {
  at: number; // ms since the alarm
  sizeBefore: number;
  sizeAfter: number;
  liqPx: number;
}

export interface Moment {
  t0: number; // the alarm tick, keeper clock
  liqFrom: number;
  dryRun?: boolean; // the keeper runs DRY_RUN: it alarms but never sends
  /** ms since the alarm for each step reached; absent until its event arrives. */
  sent?: number;
  confirmed?: number;
  credited?: number;
  amount?: number; // USDC sent
  usdc?: number; // USDC credited
  simulated?: boolean; // the sandbox credit: Circle's forward is real, the HyperCore credit is simulated (F-29)
  forwardTx?: string; // Circle's HyperEVM forward tx
  sig?: string;
  creditPending: boolean; // the keeper gave up waiting for the testnet credit
  refused?: "cap" | "empty" | "lifetime"; // the backup could not pay: hourly cap spent, vault empty, or the testnet
  // address reached its lifetime credit limit (keeper/src/rescue.ts TESTNET_LIFETIME_LIMIT)
  failed?: string; // rescue_failed or rescue_skipped, in the keeper's words
  cuts: Cut[];
  last: number; // ms since the alarm of the latest step: the stopwatch stops here once the moment ends
}

export type Connection = "connecting" | "live" | "offline";

/** The reserve and its limits as the program holds them (keeper `backup` event), in USDC. */
export interface Backup {
  vault: number;
  maxPerRescue: number;
  maxPerHour: number;
  hourlyLeft: number;
  shrinkOptIn: boolean;
  paused: boolean;
  lifetimeLeft?: number; // testnet only: what Hyperliquid testnet will still credit to this address
}

export type Tone = "muted" | "alarm" | "talos" | "ok" | "warn" | "cut";
/** One line of the terminal's log: a keeper step in words, with the explorer it points to. */
export interface LogItem {
  t: number; // keeper clock
  tone: Tone;
  k: string; // the step, in two or three words
  text: string;
  sinceAlarm?: number; // ms, for steps of the open moment
  link?: "solana" | "circle" | "hl";
  href?: string; // that explorer's page for this very step (its own signature), so old lines keep their link
  first?: number; // keeper time of the first of a run of repeats (the line's identity)
  n?: number; // how many times in a row the keeper said it (a refusal repeats every tick between cuts)
}

/** A mark price with its time, for the chart. */
export interface Mark {
  t: number;
  px: number;
}

export interface State {
  connection: Connection;
  /** Alarms before this time (keeper clock) are history from the replay: they update the gauge but open no moment. */
  since: number;
  seen: number; // the latest event time seen, keeper clock
  hlUser?: string;
  coin?: string;
  price?: number;
  liqPx?: number;
  distance?: number;
  full: number; // the largest distance seen, so the ring reads as "how much of the cushion is left"
  size: number;
  reserve: number; // the rim: 1, or 0 once the backup could not pay
  moment: Moment | null;
  marks: Mark[]; // the last PRICES_MAX ticks, oldest first
  alarmPrice?: number;
  backup?: Backup;
  log: LogItem[]; // the last LOG_MAX steps, oldest first
}

export const PRICES_MAX = 180; // three minutes of one-second ticks
export const LOG_MAX = 40;

export type Action =
  | { kind: "event"; e: KeeperEvent }
  | { kind: "open"; at: number } // the stream (re)connected at local time `at`
  | { kind: "offline" }
  | { kind: "reset" }; // the Reset button: everything seen so far is history, the next alarm opens a moment

/** How far back a replayed alarm still opens the moment: the keeper waits up to 120 s for the credit, and cuts follow
 *  a minute apart, so one moment spans a few minutes. */
export const REPLAY_WINDOW_MS = 300_000;
/** keeper/src/rescue.ts: the error the executor emits when no HyperCore credit arrives (CREDIT_TIMEOUT_MS). */
const CREDIT_TIMEOUT = /^no HyperCore credit within/;
/** keeper/src/rescue.ts: the errors that end a rescue before any send (a paused reserve, a side mismatch). */
const NO_SEND = /^reserve (is paused|protects)/;
/** keeper/src/rescue.ts simulateCredit (F-29): Circle's forward failed, so nothing will be credited. */
const FORWARD_FAILED = /^Circle's forward to HyperCore FAILED/;

export const initial = (at = 0): State => ({
  connection: "connecting",
  since: at - REPLAY_WINDOW_MS,
  seen: 0,
  full: 0,
  size: 1,
  reserve: 1,
  moment: null,
  marks: [],
  log: [],
});

const num = (v: unknown): number | undefined => (v === undefined || v === null ? undefined : Number(v));
const usdc6 = (v: unknown) => Number(v) / 1e6; // bigints arrive as strings of 6-decimal units

function open(s: State, t0: number, liqFrom: number, dryRun = false): Moment | null {
  return t0 < s.since ? null : { t0, liqFrom, dryRun, creditPending: false, cuts: [], last: 0 };
}

/** Events that start a moment of their own when none is open: a later rescue, or the cap and the cut it leads to. */
const OPENERS = new Set(["rescue_sent", "refused_cap", "reserve_empty", "shrunk"]);

/** The moment an event belongs to: the open one, or a new one when a step arrives with none open (or after a rescue
 *  that already ended, as when the hourly cap allows a second one). */
function momentFor(s: State, e: KeeperEvent): Moment | null {
  const m = s.moment;
  if (m && !(e.type === "rescue_sent" && end(m))) return m;
  if (!OPENERS.has(e.type)) return null; // a confirm, credit or error with no send in view is history
  const ago = e.type === "rescue_sent" ? (num(e.secondsSinceAlarm) ?? 0) * 1000 : 0;
  return open(s, e.t - ago, s.liqPx ?? 0);
}

/** What an event says about the position and the backup, whether or not a moment is open. */
function gauge(s: State, e: KeeperEvent): State {
  switch (e.type) {
    case "rescue_sent":
      return { ...s, reserve: 1 };
    case "refused_cap":
    case "reserve_empty":
      return { ...s, reserve: 0 };
    case "shrunk":
      return { ...s, size: Number(e.sizeAfter), liqPx: Number(e.liqPx) };
    case "hl_credited":
      // A simulated credit moves the test position's line; the next tick then agrees, so it is not read as a reset.
      return e.liqPx === undefined ? s : { ...s, liqPx: Number(e.liqPx) };
  }
  return s;
}

/** Which limit stopped the backup: the vault, the testnet lifetime limit (refused_cap carries testnetLifetimeLeft only
 *  then), or the hour's cap. */
const refusal = (e: KeeperEvent): "cap" | "empty" | "lifetime" =>
  e.type === "reserve_empty" ? "empty" : e.testnetLifetimeLeft !== undefined ? "lifetime" : "cap";

/** Why a rescue did not go out, in the keeper's terms (keeper/src/rescue.ts). */
const why = (e: KeeperEvent) =>
  String(e.error ?? (e.stale ? "stale price, press crash again" : (e.reason ?? "alarm no longer crossed")));

const STEPS = new Set([
  "rescue_sent",
  "solana_confirmed",
  "hl_credited",
  "refused_cap",
  "reserve_empty",
  "rescue_failed",
  "rescue_skipped",
  "shrunk",
  "error",
]);

function step(s: State, e: KeeperEvent): State {
  const m = STEPS.has(e.type) ? momentFor(s, e) : null;
  if (!m) return s;
  const at = e.t - m.t0;
  const n: Moment = { ...m, last: Math.max(m.last, at) };
  switch (e.type) {
    case "rescue_sent":
      return { ...s, moment: { ...n, sent: at, amount: Number(e.amount) / 1e6 } };
    case "solana_confirmed":
      return { ...s, moment: { ...n, confirmed: at, sig: typeof e.sig === "string" ? e.sig : m.sig } };
    case "hl_credited":
      return {
        ...s,
        moment: {
          ...n,
          credited: at,
          usdc: num(e.usdc),
          simulated: e.simulated === true,
          forwardTx: typeof e.forwardTxHash === "string" ? e.forwardTxHash : undefined,
        },
      };
    case "refused_cap":
    case "reserve_empty":
      if (m.refused) return s; // it repeats on every tick between cuts: the first one is the step
      return { ...s, moment: { ...n, refused: refusal(e) } };
    case "rescue_failed":
    case "rescue_skipped":
      return { ...s, moment: { ...n, failed: why(e) } };
    case "shrunk": {
      const cut = { at, sizeBefore: Number(e.sizeBefore), sizeAfter: Number(e.sizeAfter), liqPx: Number(e.liqPx) };
      return { ...s, moment: { ...n, cuts: [...m.cuts, cut] } };
    }
    case "error":
      // The credit timeout and the no-send refusals end a step; other errors are retried sends or a bad read, and the
      // next event says more.
      if (m.sent === undefined && NO_SEND.test(String(e.error))) return { ...s, moment: { ...n, failed: why(e) } };
      if (FORWARD_FAILED.test(String(e.error))) return { ...s, moment: { ...n, failed: why(e) } };
      if (!CREDIT_TIMEOUT.test(String(e.error)) || m.confirmed === undefined) return s;
      return { ...s, moment: { ...n, creditPending: true } };
  }
  return s;
}

function onEvent(s: State, e: KeeperEvent): State {
  switch (e.type) {
    case "watching":
      return { ...s, hlUser: String(e.hlUser), coin: typeof e.coin === "string" ? e.coin : s.coin };
    case "sandbox_price":
      // Reset on the keeper: the same as pressing it here, so a reload's replay does not reopen the old moment.
      return e.reset === true ? { ...s, since: e.t + 1, moment: null, size: 1 } : s;
    case "backup":
      return { ...s, backup: parseBackup(e) };
    case "tick": {
      const liqPx = Number(e.liqPx);
      const distance = Number(e.distance);
      // In the sandbox only a cut or a reset moves liqPx; a cut arrives as `shrunk` first, so any other move is a reset.
      const reset = s.liqPx !== undefined && liqPx !== s.liqPx;
      return {
        ...s,
        price: Number(e.mark),
        liqPx,
        distance,
        full: Math.max(s.full, distance),
        size: reset ? 1 : s.size,
        alarmPrice: num(e.alarmPrice) ?? s.alarmPrice,
        marks: [...s.marks, { t: e.t, px: Number(e.mark) }].slice(-PRICES_MAX),
      };
    }
    case "alarm":
      return { ...s, liqPx: Number(e.liqPx), moment: open(s, e.t, Number(e.liqPx), e.dryRun === true) ?? s.moment };
  }
  return step(gauge(s, e), e);
}

/** A `backup` event in USDC (shared with /dashboard). */
export const parseBackup = (e: KeeperEvent): Backup => ({
  vault: usdc6(e.vault),
  maxPerRescue: usdc6(e.maxPerRescue),
  maxPerHour: usdc6(e.maxPerHour),
  hourlyLeft: usdc6(e.hourlyLeft),
  shrinkOptIn: e.shrinkOptIn === true,
  paused: e.paused === true,
  lifetimeLeft: e.testnetLifetimeLeft === undefined ? undefined : usdc6(e.testnetLifetimeLeft),
});

const money = (x: number) => `${x.toFixed(2)} USDC`;
const usd = (x: unknown) => `$${Number(x).toFixed(2)}`;
const share = (x: unknown) => `${Math.round(Number(x) * 100)}%`;

/** The log line for an event, or null for the ones the panels already show (ticks, backup snapshots). */
export function describe(e: KeeperEvent): Omit<LogItem, "t" | "sinceAlarm"> | null {
  switch (e.type) {
    case "watching":
      return { tone: "muted", k: "watching", text: `${String(e.coin)} for ${String(e.hlUser).slice(0, 8)}…` };
    case "sandbox_price":
      return e.reset === true
        ? { tone: "muted", k: "reset", text: `the test price is back at ${usd(e.price)}` }
        : { tone: "muted", k: "test price", text: `set to ${usd(e.price)}` };
    case "alarm":
      return {
        tone: "alarm",
        k: "alarm",
        text: e.dryRun ? `mark ${usd(e.mark)}; dry run, nothing will be sent` : `mark ${usd(e.mark)} crossed the alarm`,
      };
    case "alarm_cleared":
      return { tone: "muted", k: "alarm cleared", text: "the price moved back" };
    case "rescue_sent":
      return { tone: "talos", k: "rescue sent", text: `${money(usdc6(e.amount))} from your Solana reserve` };
    case "solana_confirmed":
      return { tone: "talos", k: "Solana confirmed", text: "burned through Circle's CCTP V2", link: "solana" };
    case "hl_credited":
      return e.simulated === true
        ? {
            tone: "ok",
            k: "credited",
            text: `${money(Number(e.usdc ?? 0))} added to the test position; Circle's forward is real`,
            link: "circle",
          }
        : { tone: "ok", k: "credited", text: `${money(Number(e.usdc ?? 0))} on your Hyperliquid balance`, link: "hl" };
    case "refused_cap":
      return {
        tone: "warn",
        k: "not sent",
        text: refusal(e) === "lifetime" ? "testnet address at its lifetime deposit limit" : "the hour's cap is spent",
      };
    case "reserve_empty":
      return { tone: "warn", k: "not sent", text: "the vault is empty" };
    case "rescue_failed":
    case "rescue_skipped":
      return {
        tone: "warn",
        k: "not sent",
        text: e.reason === "fee_share" ? "Circle's fee would be too large a share" : why(e),
      };
    case "shrunk":
      return {
        tone: "cut",
        k: "trimmed 25%",
        text: `size ${share(e.sizeBefore)} → ${share(e.sizeAfter)}, liquidation ${usd(e.liqPx)}`,
      };
    case "error":
      if (CREDIT_TIMEOUT.test(String(e.error)))
        return { tone: "warn", k: "credit pending", text: "no testnet credit within 120 s", link: "circle" };
      return { tone: "warn", k: "keeper error", text: String(e.error).slice(0, 120) };
  }
  return null;
}

function logged(s: State, e: KeeperEvent): State {
  const d = describe(e);
  if (!d) return s;
  const m = s.moment;
  const sig = typeof e.sig === "string" ? e.sig : m?.sig;
  const href = d.link && links(sig, s.hlUser)[d.link];
  const own = m && e.t >= m.t0 && (e.type === "alarm" || STEPS.has(e.type)); // a step of the open moment
  const item: LogItem = { ...d, t: e.t, ...(own && { sinceAlarm: e.t - m.t0 }), ...(href && { href }) };
  return { ...s, log: appendLog(s.log, item) };
}

/** Adds a line, folding a repeat of the last one into a count at the latest time; keeps the last LOG_MAX. */
export function appendLog(log: LogItem[], item: LogItem): LogItem[] {
  const prev = log.at(-1);
  if (prev && prev.k === item.k && prev.text === item.text)
    return [...log.slice(0, -1), { ...item, first: prev.first ?? prev.t, n: (prev.n ?? 1) + 1 }];
  return [...log, item].slice(-LOG_MAX);
}

export function reduce(s: State, a: Action): State {
  switch (a.kind) {
    case "event":
      return logged(onEvent({ ...s, seen: Math.max(s.seen, a.e.t) }, a.e), a.e);
    case "open":
      // The server replays its recent events to every new connection: rebuild from them rather than count twice.
      return { ...initial(a.at), since: Math.max(s.since, a.at - REPLAY_WINDOW_MS), connection: "live" };
    case "offline":
      return { ...s, connection: "offline" };
    case "reset": {
      const line: LogItem = { t: s.seen, tone: "muted", k: "reset", text: "the test price is back" };
      return { ...s, since: s.seen + 1, moment: null, size: 1, log: [...s.log, line].slice(-LOG_MAX) };
    }
  }
}

export type StopState = "waiting" | "sent" | "confirmed" | "burned" | "credited" | "pending" | "refused" | "failed";

/** Each stop of the rail, Solana -> Circle -> Hyperliquid, from what has arrived. */
export function stops(m: Moment): { solana: StopState; circle: StopState; hl: StopState } {
  const solana =
    m.confirmed !== undefined ? "confirmed" : m.sent !== undefined ? "sent" : m.failed ? "failed" : "waiting";
  return {
    solana: m.sent === undefined && m.refused ? "refused" : solana,
    circle: m.confirmed !== undefined ? "burned" : "waiting",
    hl: m.credited !== undefined ? "credited" : m.creditPending ? "pending" : "waiting",
  };
}

export type End =
  | { kind: "cut"; size: number; liqPx: number }
  | { kind: "credited"; usdc?: number }
  | { kind: "pending" }
  | { kind: "failed"; why: string }
  | { kind: "refused"; why: "cap" | "empty" | "lifetime" } // nothing sent and no cut followed (cut off, or within its minute)
  | { kind: "dry" }; // DRY_RUN: the alarm is all there is

/** The honest end state, or null while the moment is still running. A cut is the last word once it happens. */
export function end(m: Moment): End | null {
  const cut = m.cuts.at(-1);
  if (cut) return { kind: "cut", size: cut.sizeAfter, liqPx: cut.liqPx };
  if (m.credited !== undefined) return { kind: "credited", usdc: m.usdc };
  if (m.creditPending) return { kind: "pending" };
  if (m.failed) return { kind: "failed", why: m.failed };
  if (m.sent === undefined && m.refused) return { kind: "refused", why: m.refused };
  if (m.sent === undefined && m.dryRun) return { kind: "dry" };
  return null;
}

/** Explorer links for each stop: Solana devnet, Circle's Iris sandbox (source domain 5 is Solana, per
 *  https://developers.circle.com/cctp/supported-domains), and the Hyperliquid testnet explorer for the recipient. */
export function links(sig?: string, hlUser?: string) {
  return {
    solana: sig && `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
    circle: sig && `https://iris-api-sandbox.circle.com/v2/messages/5?transactionHash=${sig}`,
    hl: hlUser && `https://app.hyperliquid-testnet.xyz/explorer/address/${hlUser}`,
  };
}

/** The sandbox position's reserve from the keeper's /health, or null. The keeper also watches real reserves (F-34);
 *  without this filter their ticks and backups interleave with the test position's on this page. */
export function sandboxReserve(health: unknown): string | null {
  const ps = (health as { positions?: { reserve?: unknown; sandbox?: unknown }[] } | null)?.positions;
  const p = Array.isArray(ps) ? ps.find((x) => x?.sandbox === true && typeof x.reserve === "string") : undefined;
  return p ? (p.reserve as string) : null;
}

/** Why a backup could not pay, in words (Moment.refused). Shared by the terminal and the 60-second path. */
export const REFUSED = {
  empty: "the vault is empty",
  cap: "the hour's cap is spent",
  lifetime: "this testnet address reached Hyperliquid's lifetime deposit limit",
} as const;
