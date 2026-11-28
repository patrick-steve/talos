// Keeper config: keeper/config.json (or KEEPER_CONFIG), validated up front so a typo fails at start, not mid-watch.
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import type { Side } from "../../sdk/src/alarm.js";
import { PYTH_FEEDS, coinFeed, reservePda } from "../../sdk/src/program.js";

/** Judge sandbox (docs/sandbox.md): a simulated position whose mark is a price the keeper sets. */
export interface SandboxConfig {
  side: Side;
  liqPx: number;
  startPrice: number;
  size?: number;
  marginUsdc?: number; // the simulated position's margin, for a simulated credit (default 10)
}

export interface WatchConfig {
  owner: string; // Solana pubkey of the reserve owner
  hlUser: `0x${string}`; // the owner's perps account
  coin: string;
  agentKeyEnv?: string; // env var holding the trader's agent key
  sandbox?: SandboxConfig;
  reserve?: string; // set for reserves found on chain (keeper/src/discover.ts): the account's own address
}

/** The reserve a position belongs to: the discovered account itself, or the PDA of a configured one. */
export const reserveOf = (c: WatchConfig) =>
  c.reserve ? new PublicKey(c.reserve) : reservePda(new PublicKey(c.owner), c.hlUser, coinFeed(c.coin));

export interface KeeperConfig {
  rpc?: string;
  cluster: "mainnet" | "devnet";
  testnetHl: boolean;
  tickMs: number;
  eventsPort: number;
  rescueLog?: string; // JSONL path for rescue latency lines; default docs/rescue-log.jsonl
  maxDiscovered: number; // sign-up: at most this many positions found on chain (docs/keeper.md#sign-up)
  positions: WatchConfig[];
}

const DEFAULT_PATH = new URL("../config.json", import.meta.url);
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function fail(field: string, why: string): never {
  throw new Error(`config: ${field} ${why}`);
}

function optString(field: string, v: unknown) {
  if (v !== undefined && typeof v !== "string") fail(field, "must be a string");
  return v as string | undefined;
}

function posInt(field: string, v: unknown, dflt: number) {
  if (v === undefined) return dflt;
  if (!Number.isInteger(v) || (v as number) <= 0) fail(field, `must be a positive integer, got ${v}`);
  return v as number;
}

// Strings only: PublicKey also takes numbers and byte arrays.
function isPublicKey(s: string) {
  try {
    new PublicKey(s);
    return true;
  } catch {
    return false;
  }
}

function watch(i: number, v: unknown): WatchConfig {
  if (typeof v !== "object" || v === null) fail(`positions[${i}]`, "must be an object");
  const p = v as Record<string, unknown>;
  const f = (k: string) => `positions[${i}].${k}`;
  if (typeof p.owner !== "string" || !isPublicKey(p.owner)) fail(f("owner"), `is not a Solana public key: ${p.owner}`);
  if (typeof p.hlUser !== "string" || !EVM_ADDRESS.test(p.hlUser)) fail(f("hlUser"), `is not 0x + 40 hex: ${p.hlUser}`);
  // The coin picks the reserve's address (its Pyth feed is a seed), so only markets with a feed are watchable.
  if (typeof p.coin !== "string" || !Object.hasOwn(PYTH_FEEDS, p.coin))
    fail(f("coin"), `must be one of ${Object.keys(PYTH_FEEDS).join(", ")}: ${p.coin}`);
  const agentKeyEnv = optString(f("agentKeyEnv"), p.agentKeyEnv);
  return {
    owner: p.owner,
    hlUser: p.hlUser as `0x${string}`,
    coin: p.coin,
    ...(agentKeyEnv && { agentKeyEnv }),
    ...(p.sandbox !== undefined && { sandbox: sandbox(f("sandbox"), p.sandbox) }),
  };
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function sandbox(field: string, v: unknown): SandboxConfig {
  if (typeof v !== "object" || v === null) fail(field, "must be an object");
  const s = v as Record<string, unknown>;
  if (s.side !== "long" && s.side !== "short") fail(`${field}.side`, `must be "long" or "short", got ${s.side}`);
  for (const k of ["liqPx", "startPrice"]) if (!positive(s[k])) fail(`${field}.${k}`, `must be > 0, got ${s[k]}`);
  const { side, liqPx, startPrice } = s as unknown as SandboxConfig;
  if (side === "long" ? startPrice <= liqPx : startPrice >= liqPx)
    fail(`${field}.startPrice`, `must be on the safe side of liqPx for a ${side}`);
  if (s.size !== undefined && !positive(s.size)) fail(`${field}.size`, `must be > 0, got ${s.size}`);
  if (s.marginUsdc !== undefined && !positive(s.marginUsdc))
    fail(`${field}.marginUsdc`, `must be > 0, got ${s.marginUsdc}`);
  return {
    side,
    liqPx,
    startPrice,
    ...(s.size !== undefined && { size: s.size as number }),
    ...(s.marginUsdc !== undefined && { marginUsdc: s.marginUsdc as number }),
  };
}

export function loadConfig(path: string | URL = process.env.KEEPER_CONFIG ?? DEFAULT_PATH): KeeperConfig {
  const c = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  // Empty is allowed: a keeper with sign-up on (docs/keeper.md#sign-up) finds its reserves on chain.
  if (!Array.isArray(c.positions)) fail("positions", "must be an array");
  if (c.testnetHl !== undefined && typeof c.testnetHl !== "boolean") fail("testnetHl", "must be a boolean");
  const cluster = c.cluster ?? "mainnet";
  if (cluster !== "mainnet" && cluster !== "devnet") fail("cluster", `must be "mainnet" or "devnet", got ${cluster}`);
  const cfg: KeeperConfig = {
    rpc: optString("rpc", c.rpc),
    cluster,
    testnetHl: (c.testnetHl as boolean | undefined) ?? false,
    tickMs: posInt("tickMs", c.tickMs, 1000),
    eventsPort: posInt("eventsPort", c.eventsPort, 8787),
    rescueLog: optString("rescueLog", c.rescueLog),
    maxDiscovered: posInt("maxDiscovered", c.maxDiscovered, 50),
    positions: c.positions.map((p, i) => watch(i, p)),
  };
  // The sandbox moves a price the program trusts: it must never run against mainnet.
  if (cfg.positions.some((p) => p.sandbox) && (cluster !== "devnet" || !cfg.testnetHl))
    fail("positions", 'with sandbox need cluster "devnet" and testnetHl true');
  // The /sandbox page shows one position and its buttons drive the first sandbox one: a sandbox keeper watches one.
  if (cfg.positions.some((p) => p.sandbox) && cfg.positions.length > 1)
    fail("positions", "with sandbox must hold one position");
  return cfg;
}
