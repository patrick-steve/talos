// /dashboard's pure parts: the keeper's filtered event stream folded into one view per reserve (the latest tick, the
// backup, the rescue log), the "keeper online" state from GET /health, and the amount rules for withdraw and sweep.
// The stream and the /health shapes are docs/keeper.md#events; the log reuses the terminal's LogItem and its folding.
import { appendLog, parseBackup, type Backup, type KeeperEvent, type LogItem } from "../sandbox/state.js";

/** The keeper takes at most 20 `reserve` values per request (docs/keeper.md, the reserve filter). */
export const MAX_STREAM_RESERVES = 20;
/** The keeper is online while its last good read of the position is younger than this. */
export const ONLINE_SECS = 10;
/** The keeper ticks every second; a tick older than this means it has stopped emitting them for this reserve. */
export const TICK_FRESH_MS = ONLINE_SECS * 1000;
/** /health is polled every 10 s; an answer older than this (local clock) means the keeper stopped answering. */
export const HEALTH_STALE_MS = 20_000;
/** Circle keeps about 0.5 USDC of each HyperCore withdrawal (docs/sweep.md#fees), so a sweep below this nets little. */
export const MIN_SWEEP_USDC = 1;

/** Where the explorer links point: the keeper's Solana cluster and Hyperliquid venue (GET /config). */
export interface Net {
  cluster: "mainnet" | "devnet";
  testnetHl: boolean;
}

export interface Tick {
  t: number; // keeper clock
  mark: number;
  liqPx: number;
  distance: number; // fraction of the mark
  alarm: number; // the alarm distance the keeper aims at, fraction of the mark
  alarmPrice: number; // the price at that distance
}

export interface ReserveLive {
  tick?: Tick;
  backup?: Backup;
  unwatched?: string; // the keeper's reason for not watching it; `watching` clears it
  alarmT?: number; // the latest alarm, for the seconds-since column of steps that carry no stamp of their own
  log: LogItem[];
}

export type Live = Record<string, ReserveLive>;

const usdc6 = (v: unknown) => Number(v) / 1e6; // bigints arrive as strings of 6-decimal units
const money = (x: number) => `${x.toFixed(2)} USDC`;
const usd = (x: unknown) => `$${Number(x).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function solscan(kind: "account" | "tx", id: string, cluster: Net["cluster"]) {
  return `https://solscan.io/${kind}/${encodeURIComponent(id)}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
}

/** Circle's Iris lookup of a Solana burn (source domain 5: https://developers.circle.com/cctp/supported-domains). */
export function iris(sig: string, cluster: Net["cluster"]) {
  const base = cluster === "devnet" ? "https://iris-api-sandbox.circle.com" : "https://iris-api.circle.com";
  return `${base}/v2/messages/5?transactionHash=${encodeURIComponent(sig)}`;
}

export function hlExplorer(address: string, testnetHl: boolean) {
  return `https://app.hyperliquid${testnetHl ? "-testnet" : ""}.xyz/explorer/address/${encodeURIComponent(address)}`;
}

/** A Solana signature: 64 bytes in base58. Anything else from the stream gets no link. */
const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/** Why the sweep must not be signed for this keeper, or null. HyperCore mainnet burns only to Solana mainnet and
 *  testnet only to devnet: a mixed pairing would leave the USDC in a message no Solana cluster here can redeem. */
export function sweepBlocked(net: Net): string | null {
  return (net.cluster === "mainnet") === !net.testnetHl
    ? null
    : `This keeper pairs Solana ${net.cluster} with Hyperliquid ${net.testnetHl ? "testnet" : "mainnet"}, so a ` +
        "withdrawal from Hyperliquid could not be completed on this Solana cluster. Sweeping is off here.";
}

/** The ?reserve= query for /events and /health: repeated, at most MAX_STREAM_RESERVES. */
export function reserveQuery(reserves: readonly string[]): string {
  return reserves
    .slice(0, MAX_STREAM_RESERVES)
    .map((r) => `reserve=${encodeURIComponent(r)}`)
    .join("&");
}

/** The log lines for one event, in plain words; ticks and backup snapshots show in the card instead. */
export function lines(e: KeeperEvent, net: Net): Omit<LogItem, "t" | "sinceAlarm">[] {
  const sig = typeof e.sig === "string" && SIG.test(e.sig) ? e.sig : undefined;
  switch (e.type) {
    case "alarm":
      return [
        {
          tone: "alarm",
          k: "alarm",
          text: e.dryRun
            ? `mark ${usd(e.mark)}; dry run, nothing will be sent`
            : `mark ${usd(e.mark)} crossed the alarm`,
        },
      ];
    case "alarm_cleared":
      return [{ tone: "muted", k: "alarm cleared", text: "the price moved back" }];
    case "rescue_planned":
      return [{ tone: "muted", k: "dry run", text: `would send ${money(usdc6(e.amount))}` }];
    case "rescue_sent":
      return [{ tone: "talos", k: "rescue sent", text: `${money(usdc6(e.amount))} from your Solana reserve` }];
    case "solana_confirmed":
      // The rescue transaction is also Circle's CCTP burn: Iris looks the message up by that same signature.
      return [
        sig
          ? {
              tone: "talos",
              k: "Solana confirmed",
              text: "rescue transaction landed",
              link: "solana",
              href: solscan("tx", sig, net.cluster),
            }
          : { tone: "talos", k: "Solana confirmed", text: "rescue transaction landed (seen on a re-read)" },
        sig
          ? {
              tone: "talos",
              k: "Circle CCTP",
              text: "burned; Circle attests and forwards it to Hyperliquid",
              link: "circle",
              href: iris(sig, net.cluster),
            }
          : { tone: "talos", k: "Circle CCTP", text: "burned; Circle attests and forwards it to Hyperliquid" },
      ];
    case "hl_credited":
      return [{ tone: "ok", k: "credited", text: `${money(Number(e.usdc ?? 0))} on your Hyperliquid balance` }];
    case "margin_added":
      return [
        {
          tone: "ok",
          k: "margin added",
          text:
            e.sandbox === true
              ? "test position: nothing to add on Hyperliquid"
              : e.margin === "cross"
                ? `${money(Number(e.usdc ?? 0))} backs the cross position as it landed`
                : `${money(Number(e.usdc ?? 0))} added as isolated margin`,
        },
      ];
    case "shrunk":
      return [
        {
          tone: "cut",
          k: "trimmed",
          text:
            e.fraction !== undefined
              ? `${Math.round(Number(e.fraction) * 100)}% cut, reduce-only`
              : "the test position was cut, reduce-only",
        },
      ];
    case "refused_cap":
      return [
        {
          tone: "warn",
          k: "not sent",
          text:
            e.testnetLifetimeLeft !== undefined
              ? "this testnet address reached its lifetime deposit limit"
              : "the per-rescue or hourly cap leaves less than 1 USDC",
        },
      ];
    case "reserve_empty":
      return [{ tone: "warn", k: "not sent", text: "the vault holds less than 1 USDC" }];
    case "rescue_skipped":
      return [
        {
          tone: "warn",
          k: "skipped",
          text:
            e.reason === "fee_share"
              ? "Circle's fee would be more than 5% of the amount"
              : e.stale === true
                ? "the price is too old to act on"
                : "the Pyth price has not crossed the on-chain alarm",
        },
      ];
    case "rescue_failed":
      return [
        {
          tone: "warn",
          k: "rescue failed",
          text: `after ${Number(e.attempts ?? 3)} attempts: ${String(e.error ?? "no reason given").slice(0, 120)}`,
        },
      ];
    case "position_closed":
      return [{ tone: "muted", k: "closed", text: "the position is gone on Hyperliquid" }];
    case "unwatched":
      return [{ tone: "warn", k: "not watched", text: String(e.reason ?? "the keeper gave no reason") }];
    case "error":
      return [{ tone: "warn", k: "keeper error", text: String(e.error).slice(0, 120) }];
  }
  return [];
}

/** Rescue steps that belong to the latest alarm when they carry no stamp of their own. */
const STEPS = new Set([
  "rescue_sent",
  "solana_confirmed",
  "hl_credited",
  "margin_added",
  "shrunk",
  "refused_cap",
  "reserve_empty",
  "rescue_skipped",
  "rescue_failed",
]);

const empty = (): ReserveLive => ({ log: [] });

/** One event into the view of its reserve. Events of reserves not in `s` (another owner's) are ignored. */
export function reduceLive(s: Live, e: KeeperEvent, net: Net): Live {
  const key = typeof e.reserve === "string" ? e.reserve : "";
  if (!Object.hasOwn(s, key)) return s;
  const r = s[key];
  let n: ReserveLive = r;
  switch (e.type) {
    case "tick":
      n = {
        ...r,
        tick: {
          t: e.t,
          mark: Number(e.mark),
          liqPx: Number(e.liqPx),
          distance: Number(e.distance),
          alarm: Number(e.alarm),
          alarmPrice: Number(e.alarmPrice),
        },
      };
      break;
    case "backup":
      n = { ...r, backup: parseBackup(e) };
      break;
    case "watching":
      n = { ...r, unwatched: undefined };
      break;
    case "unwatched":
      n = { ...r, unwatched: String(e.reason ?? "") };
      break;
    case "position_closed":
      n = { ...r, tick: undefined };
      break;
    case "alarm":
      n = { ...r, alarmT: e.t };
      break;
    case "alarm_cleared":
      n = { ...r, alarmT: undefined };
      break;
  }
  const stamped = typeof e.secondsSinceAlarm === "number" ? e.secondsSinceAlarm * 1000 : undefined;
  const since =
    e.type === "alarm" ? 0 : (stamped ?? (n.alarmT !== undefined && STEPS.has(e.type) ? e.t - n.alarmT : undefined));
  let log = n.log;
  for (const l of lines(e, net))
    log = appendLog(log, { ...l, t: e.t, ...(since !== undefined && { sinceAlarm: since }) });
  return { ...s, [key]: { ...n, log } };
}

/** A fresh view for these reserves; the stream replays their history on every (re)connect, so it starts empty. */
export const initialLive = (reserves: readonly string[]): Live => Object.fromEntries(reserves.map((r) => [r, empty()]));

/** GET /health, the parts the dashboard reads, with the local time the answer arrived. */
export interface Health {
  now: number; // keeper clock
  at: number; // local clock, when it arrived
  positions: { reserve: string; lastTickAgeSecs: number | null; warm: boolean; dryRun: boolean }[];
}

/** The answer if it has the documented shape, else null (read as offline). */
export function parseHealth(v: unknown, at: number): Health | null {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.ok !== true || typeof o.now !== "number" || !Array.isArray(o.positions)) return null;
  const positions = o.positions.flatMap((p: unknown) => {
    const x = (p ?? {}) as Record<string, unknown>;
    if (typeof x.reserve !== "string") return [];
    const age = typeof x.lastTickAgeSecs === "number" ? x.lastTickAgeSecs : null;
    return [{ reserve: x.reserve, lastTickAgeSecs: age, warm: x.warm === true, dryRun: x.dryRun === true }];
  });
  return { now: o.now, at, positions };
}

export type Badge = "online" | "dry" | "waiting" | "offline";

/** The latest tick, only while it is fresh on the keeper's clock (its /health `now`, advanced by the local time since
 *  that answer); a stale tick shows as "–" rather than an old price. */
export function freshTick(live: ReserveLive | undefined, health: Health | null | undefined, now: number) {
  if (!live?.tick || !health) return undefined;
  const keeperNow = health.now + (now - health.at);
  return keeperNow - live.tick.t < TICK_FRESH_MS ? live.tick : undefined;
}

/** "Keeper online" for one reserve, and what it is seeing. `health` is undefined before the first answer, null when
 *  the keeper could not be reached or answered something else; `now` is the local clock; `streamed` is false for a
 *  reserve past the first MAX_STREAM_RESERVES, which gets no live data. */
export function onlineState(
  health: Health | null | undefined,
  reserve: string,
  live: ReserveLive | undefined,
  now: number,
  streamed = true,
): { badge: Badge; text: string; note?: string } {
  if (!streamed)
    return {
      badge: "waiting",
      text: "No live data",
      note: `Live data covers your first ${MAX_STREAM_RESERVES} reserves; this one is beyond them.`,
    };
  if (health === undefined) return { badge: "waiting", text: "Checking the keeper…" };
  if (health === null) return { badge: "offline", text: "Keeper offline" };
  if (now - health.at > HEALTH_STALE_MS)
    return {
      badge: "offline",
      text: "Keeper offline",
      note: `No answer from the keeper for ${Math.round((now - health.at) / 1000)} s.`,
    };
  const p = health.positions.find((x) => x.reserve === reserve);
  if (!p) {
    if (live?.unwatched) return { badge: "offline", text: "Not watched", note: `The keeper says: ${live.unwatched}.` };
    return {
      badge: "waiting",
      text: "Waiting for the keeper",
      note: "The keeper looks for new reserves every 30 seconds.",
    };
  }
  if (p.lastTickAgeSecs === null)
    return {
      badge: "waiting",
      text: "Waiting for the keeper",
      note: "Its first read of this position is still on the way.",
    };
  if (p.lastTickAgeSecs >= ONLINE_SECS)
    return {
      badge: "offline",
      text: "Keeper offline",
      note: `Its last good read was ${Math.round(p.lastTickAgeSecs)} s ago.`,
    };
  // Reads are succeeding. A watched reserve with no tick event is one of: live mode still warming up its volatility
  // estimate (60 reads), or no open position with a liquidation price on Hyperliquid (docs/keeper.md, the loop).
  if (p.dryRun) return { badge: "dry", text: "Dry run", note: "Keeper is in dry run: it watches but will not send." };
  if (freshTick(live, health, now)) return { badge: "online", text: "Keeper online ✓" };
  if (!p.warm)
    return {
      badge: "online",
      text: "Keeper online ✓",
      note: "Warming up: the first numbers come after about a minute of reads.",
    };
  return {
    badge: "online",
    text: "Keeper online ✓",
    note: "No open position on Hyperliquid (or none with a liquidation price).",
  };
}

// USDC has 6 decimals (Circle: https://developers.circle.com/stablecoins/usdc-contract-addresses).
const AMOUNT = /^\d+(\.\d{1,6})?$/;
const units = (x: number) => Math.round(x * 1e6);
// Rounded down, so "all" never asks for more than is there; the 1e-6 absorbs float error in a value like 12.345679.
const floorUnits = (x: number) => Math.floor(x * 1e6 + 1e-6);
const text = (u: number) => (u / 1e6).toFixed(6).replace(/\.?0+$/, "");

export type Amount = { ok: true; usdc: number; text: string } | { ok: false; why: string };

/** A withdraw or sweep amount as typed: digits, at most 6 decimals, above 0 (at least `min`) and at most `max` USDC.
 *  `text` is the canonical form (no leading or trailing zeros), the string a signature should carry. */
export function parseUpTo(s: string, max: number, min?: { usdc: number; why: string }): Amount {
  const t = s.trim();
  if (t === "") return { ok: false, why: "Enter an amount." };
  if (!AMOUNT.test(t)) return { ok: false, why: "Use digits and a dot, at most 6 decimals (for example 25 or 12.5)." };
  const u = units(Number(t));
  if (u === 0) return { ok: false, why: "Enter more than 0." };
  if (min && u < units(min.usdc)) return { ok: false, why: min.why };
  if (u > floorUnits(max)) return { ok: false, why: `At most ${allOf(max)} USDC.` };
  return { ok: true, usdc: u / 1e6, text: text(u) };
}

/** A sweep amount: as parseUpTo, and at least MIN_SWEEP_USDC. */
export const parseSweep = (s: string, max: number) =>
  parseUpTo(s, max, {
    usdc: MIN_SWEEP_USDC,
    why: `At least ${MIN_SWEEP_USDC} USDC: Circle keeps about 0.5 USDC of each withdrawal.`,
  });

/** `max` rounded down to 6 decimals, without trailing zeros, for the "all" buttons. */
export const allOf = (max: number) => text(floorUnits(max));
