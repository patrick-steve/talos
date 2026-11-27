// Reserve discovery: the reserves that name this keeper, read from chain, become watched positions once their
// HyperCore address has an approved agent for that reserve's own Solana owner. Reserves are taken as found, never
// derived again, so the PDA seeds can change. `reconcile` is the whole decision, pure; main.ts only applies it.
import { PublicKey, type GetProgramAccountsFilter } from "@solana/web3.js";
import { PYTH_FEEDS } from "../../sdk/src/index.js";
import { decodeReserve } from "../../sdk/src/program.js";
import type { AgentEntry } from "./agents.js";
import type { WatchConfig } from "./config.js";

export const RESERVE_SIZE = 264; // docs/program.md#accounts
export const KEEPER_OFFSET = 93; // params start at 93 and `keeper` is their first field (docs/program.md)
export const REFUSED_RETRY_MS = 10 * 60_000; // testnet recipient check failed: try that reserve again after this

/** getProgramAccounts filters for the reserves whose `params.keeper` is `keeper`. */
export const keeperFilters = (keeper: PublicKey): GetProgramAccountsFilter[] => [
  { dataSize: RESERVE_SIZE },
  { memcmp: { offset: KEEPER_OFFSET, bytes: keeper.toBase58() } },
];

const COIN_BY_FEED = new Map(Object.entries(PYTH_FEEDS).map(([coin, feed]) => [feed, coin]));

export const coinForFeed = (feedId: Uint8Array) => COIN_BY_FEED.get(Buffer.from(feedId).toString("hex"));

export interface Watched {
  p: WatchConfig & { reserve: string };
  agent: AgentEntry;
}

export interface Found {
  watch: Watched[];
  skipped: { reserve: string; reason: string }[];
}

/** Each account a candidate position, or the reason it is not one. `agentFor` is the store's approved-and-live view. */
export function toPositions(
  accounts: { pubkey: PublicKey; data: Buffer }[],
  agentFor: (hlUser: string) => AgentEntry | undefined,
): Found {
  const out: Found = { watch: [], skipped: [] };
  for (const { pubkey, data } of accounts) {
    const reserve = pubkey.toBase58();
    let r;
    try {
      r = decodeReserve(data);
    } catch {
      out.skipped.push({ reserve, reason: "not a reserve account" });
      continue;
    }
    const coin = coinForFeed(r.params.pythFeedId);
    const agent = agentFor(r.hlRecipient);
    const owner = r.owner.toBase58();
    if (!coin) out.skipped.push({ reserve, reason: "price feed is not a supported market" });
    else if (!agent) out.skipped.push({ reserve, reason: "no approved agent for its address" });
    // Anyone can open a reserve naming any address; the trader's approval only covers the owner it was made for.
    else if (agent.owner !== owner) out.skipped.push({ reserve, reason: "owner is not the one the trader approved" });
    else out.watch.push({ p: { owner, hlUser: r.hlRecipient as `0x${string}`, coin, reserve }, agent });
  }
  return out;
}

/** What is being watched now: `agent` is the agent address for a discovered position, undefined for a config one. */
export interface LiveView {
  agent?: string;
  hlUser: string;
  coin: string;
}

export interface Plan {
  stop: { reserve: string; reason: string }[];
  start: Watched[];
  /** `unwatched` events to emit: at most one per reserve, and only when its reason changed since the last scan. */
  notes: { reserve: string; reason: string }[];
  capHit: boolean;
}

export function reconcile(o: {
  live: ReadonlyMap<string, LiveView>;
  found: Found;
  noted: ReadonlyMap<string, string>; // reserve → the reason last reported
  refusedUntil: ReadonlyMap<string, number>; // reserve → when to try its recipient check again
  now: number;
  maxDiscovered: number;
}): Plan {
  const plan: Plan = { stop: [], start: [], notes: [], capHit: false };
  const reasons = new Map<string, string>(); // one reason per reserve this scan
  const target = new Map(o.found.watch.map((w) => [w.p.reserve, w]));
  const skipReason = new Map(o.found.skipped.map((s) => [s.reserve, s.reason]));
  const taken = new Set<string>(); // hlUser|coin already protected
  let discovered = 0;

  for (const [reserve, l] of o.live) {
    const t = target.get(reserve);
    if (l.agent === undefined || t?.agent.address === l.agent) {
      taken.add(`${l.hlUser}|${l.coin}`);
      if (l.agent !== undefined) discovered++;
      continue; // a config position, or a discovered one still approved with the same agent
    }
    const reason = t ? "new agent" : (skipReason.get(reserve) ?? "reserve gone");
    plan.stop.push({ reserve, reason });
    reasons.set(reserve, reason);
  }
  const stopped = new Set(plan.stop.map((s) => s.reserve));

  // Sorted, so which of two reserves for one market wins does not depend on the RPC's order.
  for (const w of [...o.found.watch].sort((a, b) => a.p.reserve.localeCompare(b.p.reserve))) {
    const { reserve, hlUser, coin } = w.p;
    const l = o.live.get(reserve);
    if (l && !stopped.has(reserve)) continue; // already watched (a config reserve is never doubled)
    if ((o.refusedUntil.get(reserve) ?? 0) > o.now) continue; // reported when refused; retried on its own timer
    if (taken.has(`${hlUser}|${coin}`)) reasons.set(reserve, "another reserve already protects this market");
    else if (discovered >= o.maxDiscovered) {
      reasons.set(reserve, `keeper is at its cap of ${o.maxDiscovered} discovered positions`);
      plan.capHit = true;
    } else {
      plan.start.push(w);
      taken.add(`${hlUser}|${coin}`);
      discovered++;
      reasons.delete(reserve); // restarted with a new agent: the stop above needs no event of its own
    }
  }
  for (const s of o.found.skipped) {
    const configured = o.live.get(s.reserve)?.agent === undefined && o.live.has(s.reserve);
    if (!configured && !reasons.has(s.reserve)) reasons.set(s.reserve, s.reason); // config positions say nothing
  }
  for (const [reserve, reason] of reasons) if (o.noted.get(reserve) !== reason) plan.notes.push({ reserve, reason });
  return plan;
}
