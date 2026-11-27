// Agent store for sign-up: the Hyperliquid agent key the keeper acts with for each trader, on disk encrypted with
// AES-256-GCM. Only approved agents are stored; a pending one is derived again from its inputs, so asking costs no state.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { privateKeyToAccount } from "viem/accounts";

export const AGENT_NAME = "Talos"; // at most 16 characters before the suffix (approveAgent's own check)
export const AGENT_LIFETIME_MS = 180 * 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const IV_BYTES = 12; // GCM's standard nonce size
const TAG_BYTES = 16;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
/** secp256k1 group order: a private key must be in [1, n). https://www.secg.org/sec2-v2.pdf section 2.4.1 */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export interface AgentEntry {
  privateKey: `0x${string}`;
  address: `0x${string}`;
  owner: string; // the Solana owner the trader approved this agent for (base58)
  validUntil: number; // ms, as Hyperliquid reports it; the agent's signatures stop working after it
}

/** The name the trader signs: Hyperliquid reads a trailing ` valid_until <ms>` as the agent's expiry
 *  (@nktkas/hyperliquid approveAgent docs and its agentName length check). */
export const agentName = (validUntil: number) => `${AGENT_NAME} valid_until ${validUntil}`;

/** 180 days ahead, rounded down to the hour, so repeated /agent calls within an hour name the same agent. */
export const validUntilFor = (now: number) => Math.floor((now + AGENT_LIFETIME_MS) / HOUR_MS) * HOUR_MS;

/** The agent for one (trader, Solana owner, expiry): HMAC-SHA256 under the store key, read as a big-endian integer
 *  mod n. A zero result (probability about 2^-256) throws rather than shift to another key. Fields are separated by
 *  a NUL, which none of them can contain, so two different inputs never hash the same bytes. */
export function deriveAgent(storeKey: Buffer, hlUser: `0x${string}`, owner: string, validUntil: number) {
  const mac = createHmac("sha256", storeKey).update(`talos-agent\0${hlUser}\0${owner}\0${validUntil}`).digest();
  const k = BigInt("0x" + mac.toString("hex")) % SECP256K1_N;
  if (k === 0n) throw new Error("derived agent key is zero");
  const privateKey = `0x${k.toString(16).padStart(64, "0")}` as `0x${string}`;
  return { privateKey, address: privateKeyToAccount(privateKey).address.toLowerCase() as `0x${string}` };
}

/** `TALOS_AGENT_STORE_KEY`: 32 bytes as 64 hex characters, with or without 0x. */
export function parseStoreKey(hex: string | undefined): Buffer {
  const h = hex?.trim().replace(/^0x/, "") ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new Error("TALOS_AGENT_STORE_KEY must be 32 bytes as 64 hex characters");
  return Buffer.from(h, "hex");
}

/** iv ‖ tag ‖ ciphertext, base64. A wrong key or any changed byte fails `decrypt` (GCM authenticates). */
export function encrypt(key: Buffer, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function decrypt(key: Buffer, blob: string): string {
  const b = Buffer.from(blob, "base64");
  if (b.length < IV_BYTES + TAG_BYTES) throw new Error("agent store is truncated");
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  d.setAuthTag(b.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([d.update(b.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString("utf8");
}

export function normalizeUser(v: unknown): `0x${string}` {
  const s = typeof v === "string" ? v.toLowerCase() : "";
  if (!EVM_ADDRESS.test(s)) throw new Error("hlUser must be 0x + 40 hex");
  return s as `0x${string}`;
}

/** A Solana public key as base58; strings only, since PublicKey also takes numbers and byte arrays. */
export function normalizeOwner(v: unknown): string {
  try {
    if (typeof v !== "string") throw new Error();
    return new PublicKey(v).toBase58();
  } catch {
    throw new Error("owner must be a Solana public key (base58)");
  }
}

export class AgentStore {
  private entries = new Map<string, AgentEntry>();

  /** Loads `path` if it exists; a wrong key throws here, at start, rather than losing the store. */
  constructor(
    private readonly path: string,
    readonly key: Buffer,
    private readonly now: () => number = Date.now,
  ) {
    if (existsSync(path)) this.entries = new Map(JSON.parse(decrypt(key, readFileSync(path, "utf8"))));
  }

  /** The approved agent for `user`, whether or not it has expired. */
  get(user: string): AgentEntry | undefined {
    return this.entries.get(user.toLowerCase());
  }

  /** The agent the keeper may act with: approved and not expired. */
  active(user: string): AgentEntry | undefined {
    const e = this.get(user);
    return e && e.validUntil > this.now() ? e : undefined;
  }

  /** One agent per trader: a new approval (another owner, or a renewal) replaces the old one, as on Hyperliquid,
   *  where approving the same name again replaces the earlier agent. */
  put(user: `0x${string}`, e: AgentEntry) {
    this.commit(new Map(this.entries).set(user, e));
  }

  remove(user: string) {
    const next = new Map(this.entries);
    if (next.delete(user.toLowerCase())) this.commit(next);
  }

  // Save first and swap after, so a failed write leaves memory and disk the same. The temporary file is synced
  // before the rename, so a crash leaves either the old store or the new one, never half of one; 0600, hot keys.
  private commit(next: Map<string, AgentEntry>) {
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, encrypt(this.key, JSON.stringify([...next])));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
    this.entries = next;
  }
}
