// The keeper's public settings (GET /config, docs/keeper.md#sign-up): which keeper, cluster and markets the app signs
// reserves for. The keeper is not trusted with what the owner signs: the program id and every market's Pyth feed must
// equal the SDK's own constants, or the config is refused. Pure: the fetch and the hook live in hooks.ts.
import "./buffer.js";
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, PYTH_FEEDS } from "../../../sdk/src/program.js";

export type Cluster = "mainnet" | "devnet";

export interface TalosConfig {
  keeper: string;
  programId: string;
  cluster: Cluster;
  testnetHl: boolean;
  markets: { coin: string; pythFeedId: string }[];
}

/** Genesis hashes, so a wrong RPC (devnet config, mainnet endpoint) is caught before signing: `solana genesis-hash`. */
export const GENESIS: Record<Cluster, string> = {
  mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const hex = (s: string) => s.toLowerCase().replace(/^0x/, "");

function isPubkey(s: string) {
  try {
    new PublicKey(s);
    return true;
  } catch {
    return false;
  }
}

/** Checks the keeper's answer; throws naming the first bad or untrusted field. */
export function parseConfig(v: unknown): TalosConfig {
  const o = (v ?? {}) as Record<string, unknown>;
  if (!isStr(o.keeper) || !isPubkey(o.keeper)) throw new Error("config: keeper is not a Solana public key");
  if (!isStr(o.programId) || !isPubkey(o.programId)) throw new Error("config: programId is not a Solana public key");
  // A keeper naming another program would have the owner sign init/deposit into it: refuse rather than follow.
  if (o.programId !== PROGRAM_ID.toBase58())
    throw new Error(`config: programId ${o.programId} is not the Talos program ${PROGRAM_ID.toBase58()}; refusing`);
  if (o.cluster !== "mainnet" && o.cluster !== "devnet") throw new Error("config: cluster must be mainnet or devnet");
  if (!Array.isArray(o.markets)) throw new Error("config: markets missing");
  const markets = o.markets.map((m: unknown) => {
    const r = (m ?? {}) as Record<string, unknown>;
    if (!isStr(r.coin) || !isStr(r.pythFeedId)) throw new Error("config: bad market");
    const coin = r.coin.toUpperCase();
    const known = Object.hasOwn(PYTH_FEEDS, coin) ? PYTH_FEEDS[coin] : undefined;
    if (!known) throw new Error(`config: market ${coin} is not one the SDK supports`);
    // The feed is a seed of the reserve and fixed for life: a wrong one would rescue on another market's price.
    if (hex(r.pythFeedId) !== known) throw new Error(`config: ${coin} feed ${r.pythFeedId} is not Pyth's ${known}`);
    return { coin, pythFeedId: known };
  });
  return { keeper: o.keeper, programId: o.programId, cluster: o.cluster, testnetHl: o.testnetHl === true, markets };
}

/** The market entry for a coin (any case), or a readable error naming the ones this keeper watches. */
export function marketFor(config: TalosConfig, coin: string) {
  const m = config.markets.find((x) => x.coin === coin.toUpperCase());
  if (!m)
    throw new Error(`the keeper does not watch ${coin}; it watches ${config.markets.map((x) => x.coin).join(", ")}`);
  return m;
}

/** The coin a reserve's 32-byte feed id belongs to, or null for a market this keeper does not list. */
export function coinForFeed(config: TalosConfig, feedId: Uint8Array): string | null {
  const h = Array.from(feedId, (b) => b.toString(16).padStart(2, "0")).join("");
  return config.markets.find((m) => hex(m.pythFeedId) === h)?.coin ?? null;
}

/** The cluster's public RPC unless its override (VITE_SOLANA_RPC_DEVNET / _MAINNET) is set. */
export function rpcFor(cluster: Cluster, overrides: Partial<Record<Cluster, string | undefined>> = {}): string {
  const o = overrides[cluster];
  if (o) return o;
  return cluster === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com";
}
