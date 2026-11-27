// The sign-up sequence against the keeper (docs/keeper.md#sign-up): ask /agent for this trader's agent, have the
// trader approve it with their own wallet, then /register so the keeper checks the approval on Hyperliquid and keeps
// the agent. The approval is injected, so this module has no wallet or venue code. The steps are separate so a
// failed /register is retried on its own: the trader signs each offer once.

/** GET /config (keeper/src/signup.ts PublicConfig; F-32 names it TalosConfig). */
export interface TalosConfig {
  keeper: string;
  programId: string;
  cluster: "mainnet" | "devnet";
  testnetHl: boolean;
  markets: { coin: string; pythFeedId: string }[];
}

/** POST /agent's answer: the agent to approve and the name that carries its expiry. */
export interface AgentOffer {
  agentAddress: `0x${string}`;
  agentName: string;
  validUntil: number;
}

export interface Registered {
  agentAddress: string;
  validUntil: number;
}

/** A non-2xx answer from the keeper, with its own `{ error }` text. */
export class KeeperError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "KeeperError";
  }
}

export type SignUpStep = "agent" | "approve" | "register";

export interface KeeperDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Extra /register attempts while the venue does not list the approval yet (it can lag the signature). */
  retries?: number;
}

export interface SignUpDeps extends KeeperDeps {
  /** The keeper's base URL (…/api). */
  api: string;
  approve: (offer: AgentOffer) => Promise<void>;
  onStep?: (step: SignUpStep) => void;
}

/** The name keeper/src/agents.ts agentName gives; Hyperliquid reads the suffix as the expiry. The prefix must be
 *  exactly ours: approving again under a name replaces the agent the trader holds under that name. */
export const AGENT_NAME = "Talos";
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// keeper/src/agents.ts validUntilFor: now + 180 days, rounded down to the hour. The copy says "Expires in 180 days".
const MIN_LIFETIME_MS = 179 * DAY_MS;
const MAX_LIFETIME_MS = 181 * DAY_MS;
const RETRY_BASE_MS = 1500;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function call<T>(f: typeof fetch, url: string, body?: object): Promise<T> {
  const r = await f(
    url,
    body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined,
  );
  const json = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new KeeperError(r.status, json.error ?? `the keeper answered ${r.status}`);
  return json;
}

export const getConfig = (api: string, f: typeof fetch = fetch) => call<TalosConfig>(f, `${api}/config`);

/** Refuses an offer that is not exactly what the approval copy describes: our name with its expiry, and an expiry on
 *  the hour about 180 days ahead. Anything else could outlive what the trader was told or replace another agent. */
export function checkOffer(o: AgentOffer, now: number): void {
  if (!EVM_ADDRESS.test(String(o.agentAddress).toLowerCase())) throw new Error("the keeper sent a bad agent address");
  if (
    !Number.isSafeInteger(o.validUntil) ||
    o.validUntil % HOUR_MS !== 0 ||
    o.validUntil < now + MIN_LIFETIME_MS ||
    o.validUntil > now + MAX_LIFETIME_MS
  )
    throw new Error("the keeper sent an expiry that is not 180 days ahead");
  if (typeof o.agentName !== "string" || o.agentName !== `${AGENT_NAME} valid_until ${o.validUntil}`)
    throw new Error("the keeper sent an agent name that is not Talos's");
}

/** POST /agent, checked. No signature: it only names the agent to approve. */
export async function requestOffer(api: string, hlUser: string, owner: string, d: KeeperDeps = {}) {
  const o = await call<AgentOffer>(d.fetch ?? fetch, `${api}/agent`, { hlUser: hlUser.toLowerCase(), owner });
  checkOffer(o, (d.now ?? Date.now)());
  return { agentAddress: o.agentAddress, agentName: o.agentName, validUntil: o.validUntil } as AgentOffer;
}

const notListedYet = (e: unknown) => e instanceof KeeperError && /not approved by/.test(e.message);

/** The keeper refused the offer itself (expired, out of range, approved without expiry): only a new offer, and a new
 *  signature, can fix that. Every other /register failure is retried with the same signed offer. */
/** True when Hyperliquid already lists this agent for the trader, unexpired: signing it again would fail ("Extra agent
 *  already used"), so the page skips straight to /register. Happens after a reload, which forgets the signature. */
export const listsAgent = (
  agents: readonly { address: string; validUntil: number | null }[],
  agentAddress: string,
  now: number,
) => agents.some((a) => a.address.toLowerCase() === agentAddress.toLowerCase() && (a.validUntil ?? 0) > now);

export const needsNewOffer = (e: unknown) =>
  e instanceof KeeperError && /expired|out of range|call \/agent|without an expiry|validUntil must be/.test(e.message);

/** POST /register for a signed offer, retrying with backoff while Hyperliquid does not list the approval yet. */
export async function register(
  api: string,
  hlUser: string,
  owner: string,
  offer: AgentOffer,
  d: KeeperDeps = {},
): Promise<Registered> {
  const f = d.fetch ?? fetch;
  const sleep = d.sleep ?? pause;
  const retries = d.retries ?? 4;
  for (let attempt = 0; ; attempt++) {
    try {
      const reg = await call<{ ok: boolean; agentAddress: string; validUntil: number }>(f, `${api}/register`, {
        hlUser: hlUser.toLowerCase(),
        owner,
        validUntil: offer.validUntil,
      });
      if (!reg.ok) throw new KeeperError(200, "the keeper did not confirm the sign-up");
      if (String(reg.agentAddress).toLowerCase() !== offer.agentAddress.toLowerCase())
        throw new Error("the keeper registered a different agent than the one you approved");
      return { agentAddress: reg.agentAddress, validUntil: reg.validUntil };
    } catch (e) {
      if (!notListedYet(e) || attempt >= retries) throw e;
      await sleep(RETRY_BASE_MS * 2 ** attempt);
    }
  }
}

/** /agent → approve → /register in one go. */
export async function signUp(hlUser: string, owner: string, d: SignUpDeps): Promise<Registered> {
  d.onStep?.("agent");
  const offer = await requestOffer(d.api, hlUser, owner, d);
  d.onStep?.("approve");
  await d.approve(offer);
  d.onStep?.("register");
  return register(d.api, hlUser, owner, offer, d);
}
