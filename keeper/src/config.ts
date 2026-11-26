// Keeper config: keeper/config.json (or KEEPER_CONFIG), validated up front so a typo fails at start, not mid-watch.
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";

export interface WatchConfig {
  owner: string; // Solana pubkey of the reserve owner
  hlUser: `0x${string}`; // the owner's perps account
  coin: string;
  agentKeyEnv?: string; // env var holding the trader's agent key
}

export interface KeeperConfig {
  rpc?: string;
  testnetHl: boolean;
  tickMs: number;
  eventsPort: number;
  rescueLog?: string; // JSONL path for rescue latency lines; default docs/rescue-log.jsonl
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
  if (typeof p.coin !== "string" || p.coin === "") fail(f("coin"), "must be a non-empty string");
  const agentKeyEnv = optString(f("agentKeyEnv"), p.agentKeyEnv);
  return {
    owner: p.owner,
    hlUser: p.hlUser as `0x${string}`,
    coin: p.coin,
    ...(agentKeyEnv && { agentKeyEnv }),
  };
}

export function loadConfig(path: string | URL = process.env.KEEPER_CONFIG ?? DEFAULT_PATH): KeeperConfig {
  const c = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (!Array.isArray(c.positions) || c.positions.length === 0) fail("positions", "must be a non-empty array");
  if (c.testnetHl !== undefined && typeof c.testnetHl !== "boolean") fail("testnetHl", "must be a boolean");
  return {
    rpc: optString("rpc", c.rpc),
    testnetHl: (c.testnetHl as boolean | undefined) ?? false,
    tickMs: posInt("tickMs", c.tickMs, 1000),
    eventsPort: posInt("eventsPort", c.eventsPort, 8787),
    rescueLog: optString("rescueLog", c.rescueLog),
    positions: c.positions.map((p, i) => watch(i, p)),
  };
}
