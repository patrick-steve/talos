// Sign-up routes (docs/keeper.md#sign-up): name the agent a trader approves for one Solana owner, check the approval
// on Hyperliquid before storing anything, and tell the app which keeper, cluster and markets to set a reserve up for.
import { PYTH_FEEDS } from "../../sdk/src/index.js";
import { agentName, deriveAgent, normalizeOwner, normalizeUser, validUntilFor, type AgentStore } from "./agents.js";
import { HttpError, type Emit, type GetRoute, type Route } from "./events.js";

export type ApprovedAgents = (user: `0x${string}`) => Promise<{ address: string; validUntil: number | null }[]>;

export interface SignupDeps {
  store: AgentStore;
  /** The agents `user` has approved on Hyperliquid (HlReader.agents). */
  agents: ApprovedAgents;
  allow: (ip: string) => boolean; // per caller
  allowVenue: () => boolean; // all callers together: every /register that reaches Hyperliquid
  emit: Emit;
  onRegistered: () => void; // look for the trader's reserves now rather than at the next scan
  now?: () => number;
}

export interface PublicConfig {
  keeper: string;
  programId: string;
  cluster: "mainnet" | "devnet";
  testnetHl: boolean;
  markets: { coin: string; pythFeedId: string }[];
}

const TOO_MANY = "too many requests, try again in a minute";

/** Fixed window per key: at most `max` calls each `windowMs`. Small on purpose: sign-up is a few calls per trader. */
export function rateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const seen = new Map<string, { start: number; n: number }>();
  return (key: string) => {
    const t = now();
    const w = seen.get(key);
    if (!w || t - w.start >= windowMs) {
      if (seen.size > 10_000) seen.clear(); // bound the map; a reset only lets a few extra calls through
      seen.set(key, { start: t, n: 1 });
      return true;
    }
    return ++w.n <= max;
  };
}

function args(body: unknown) {
  const b = (body ?? {}) as { hlUser?: unknown; owner?: unknown; validUntil?: unknown };
  return { user: normalizeUser(b.hlUser), owner: normalizeOwner(b.owner), validUntil: b.validUntil };
}

export function signupRoutes(d: SignupDeps): Record<string, Route> {
  const now = d.now ?? Date.now;
  const gate = (ip: string) => {
    if (!d.allow(ip)) throw new HttpError(429, TOO_MANY);
  };
  return {
    // Stateless: the agent is derived from its inputs, so asking twice gives the same answer and stores nothing.
    "/agent": async (body, { ip }) => {
      gate(ip);
      const { user, owner } = args(body);
      const validUntil = validUntilFor(now());
      const { address } = deriveAgent(d.store.key, user, owner, validUntil);
      return { agentAddress: address, agentName: agentName(validUntil), validUntil };
    },
    "/register": async (body, { ip }) => {
      gate(ip);
      const { user, owner, validUntil } = args(body);
      // Only expiries /agent can have handed out: on the hour, in the future, at most 180 days (and an hour) ahead.
      if (!Number.isSafeInteger(validUntil) || (validUntil as number) % 3_600_000 !== 0)
        throw new Error("validUntil must be the value /agent returned");
      const until = validUntil as number;
      if (until <= now() || until > validUntilFor(now()) + 3_600_000)
        throw new Error("validUntil is out of range: call /agent again");
      const agent = deriveAgent(d.store.key, user, owner, until);
      const had = d.store.active(user);
      if (had?.address === agent.address) return { ok: true, agentAddress: agent.address, validUntil: had.validUntil };
      if (!d.allowVenue()) throw new HttpError(429, TOO_MANY);
      // The approval itself is the proof: only the key of `user` can approve an agent for `user`, and this agent
      // exists only for this owner, so approving it is consent for reserves owned by `owner` and nobody else.
      const listed = (await d.agents(user)).find((a) => a.address.toLowerCase() === agent.address);
      if (!listed) throw new Error(`agent ${agent.address} is not approved by ${user} on Hyperliquid yet`);
      if (listed.validUntil === null)
        throw new Error("the agent was approved without an expiry: approve the name /agent gave");
      if (listed.validUntil <= now()) throw new Error("the approved agent has expired: call /agent for a new one");
      d.store.put(user, { ...agent, owner, validUntil: listed.validUntil }); // Hyperliquid's expiry wins
      d.emit({
        type: "registered",
        reserve: "",
        hlUser: user,
        owner,
        agentAddress: agent.address,
        validUntil: listed.validUntil,
      });
      d.onRegistered();
      return { ok: true, agentAddress: agent.address, validUntil: listed.validUntil };
    },
  };
}

export function configRoute(
  c: Omit<PublicConfig, "markets">,
  allow: (ip: string) => boolean,
): Record<string, GetRoute> {
  const body: PublicConfig = {
    ...c,
    markets: Object.entries(PYTH_FEEDS).map(([coin, pythFeedId]) => ({ coin, pythFeedId })),
  };
  return {
    "/config": async ({ ip }) => {
      if (!allow(ip)) throw new HttpError(429, TOO_MANY);
      return body;
    },
  };
}
