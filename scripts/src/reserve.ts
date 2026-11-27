// Owner CLI for a Talos reserve (until the app exists). Built only on the SDK; signs with SOLANA_KEYPAIR_PATH.
// Every state-changing command is a dry run that prints the plan unless --send is given; status only reads.
import { readFileSync } from "node:fs";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DEFAULTS,
  DISC,
  PYTH_FEEDS,
  SIDE_LONG,
  SIDE_SHORT,
  USDC_MINT_MAINNET,
  checkRecipient,
  coinFeed,
  depositIx,
  feedIdBytes,
  getReserve,
  initReserveIx,
  reservePda,
  setPaused,
  updateAlarmIx,
  updateParamsIx,
  withdraw,
  type ReserveParams,
} from "../../sdk/src/index.js";

export const USAGE = `usage: npm run reserve -- <command> --hl 0x<HyperCore address> --coin SOL|BTC|ETH [--send]
  init --side long|short --alarm <price> --keeper <pubkey>
       [--per-rescue 50 --per-hour 100 --fee-cap 0.5 --tol-bps 50 --max-age 60 --cooldown 30
        --keeper-move-bps 1000 --shrink --force-recipient]
  deposit <usdc>       withdraw <usdc>       set-alarm <price>
  pause                unpause               status (read only)
  set-shrink on|off    (rewrites the reserve's params with only the 25% cut opt-in changed)
  set-caps [--per-rescue <usdc>] [--per-hour <usdc>] [--fee-cap <usdc>]   (only the caps given change)
One reserve per owner, --hl address and --coin.
State-changing commands print the plan and send nothing unless --send is given.`;

/** Same priority fee as the other scripts; enough to land during mainnet congestion. */
const PRIORITY_MICRO_LAMPORTS = 50_000;
/** Prototype default; per-hour defaults to twice it. The other init defaults come from the SDK's DEFAULTS. */
const DEFAULT_PER_RESCUE_USDC = 50;
const U16 = 0xffff;
const U32 = 0xffff_ffff;

export class UsageError extends Error {}

const INIT_FLAGS = ["side", "alarm", "keeper", "per-rescue", "per-hour", "fee-cap"];
const INIT_INTS = ["tol-bps", "max-age", "cooldown", "keeper-move-bps"];
const COMMANDS: Record<string, { value?: string; flags: string[] }> = {
  init: { flags: [...INIT_FLAGS, ...INIT_INTS, "shrink", "force-recipient", "send"] },
  deposit: { value: "usdc", flags: ["send"] },
  withdraw: { value: "usdc", flags: ["send"] },
  "set-alarm": { value: "price", flags: ["send"] },
  "set-shrink": { value: "on|off", flags: ["send"] },
  "set-caps": { flags: ["per-rescue", "per-hour", "fee-cap", "send"] },
  pause: { flags: ["send"] },
  unpause: { flags: ["send"] },
  status: { flags: [] },
};
const BOOLEAN = new Set(["send", "shrink", "force-recipient"]);

export interface Command {
  cmd: string;
  hl: string;
  /** The market, upper case; with the owner and hl it picks the reserve. */
  coin: string;
  send: boolean;
  /** init only: create the reserve even if the recipient check fails (docs/sandbox.md). */
  forceRecipient?: boolean;
  /** USDC for deposit/withdraw, price for set-alarm. */
  value?: number;
  /** set-shrink only: the new opt-in. */
  shrink?: boolean;
  /** set-caps only: the caps to change, in USDC base units. */
  caps?: { maxPerRescue?: bigint; maxPerHour?: bigint; maxFeeCap?: bigint };
  params?: ReserveParams;
}

const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const e8 = (n: number) => BigInt(Math.round(n * 1e8));
/** A plain decimal (no hex or exponent) with at most `decimals` places, at least one base unit, and under 2^64 units. */
const positive = (s: string | undefined, what: string, decimals = 6) => {
  const n = Number(s);
  const plain = new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(s ?? "");
  const units = plain ? (decimals === 6 ? usdc : e8)(n) : 0n;
  if (units <= 0n || units >= 2n ** 64n)
    throw new UsageError(`${what} must be a positive number with at most ${decimals} decimals`);
  return n;
};
const price = (s: string | undefined, what: string) => positive(s, what, 8);

/** Parses and validates everything before any key or network access. Throws UsageError. */
export function parseArgs(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  const spec = COMMANDS[cmd ?? ""];
  if (!spec) throw new UsageError(cmd ? `unknown command ${cmd}` : "no command");
  const f: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const name = a.slice(2);
    if (name !== "hl" && name !== "coin" && !spec.flags.includes(name))
      throw new UsageError(`unknown flag --${name} for ${cmd}`);
    if (name in f) throw new UsageError(`--${name} given twice`);
    if (BOOLEAN.has(name)) f[name] = "true";
    else if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) throw new UsageError(`--${name} needs a value`);
    else f[name] = rest[++i];
  }
  if (pos.length !== (spec.value ? 1 : 0))
    throw new UsageError(`${cmd} takes ${spec.value ? `<${spec.value}>` : "no value"}`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(f.hl ?? "")) throw new UsageError("--hl must be a 0x + 40 hex HyperCore address");
  const coin = f.coin?.toUpperCase() ?? "";
  if (!Object.hasOwn(PYTH_FEEDS, coin))
    throw new UsageError(`--coin must be one of ${Object.keys(PYTH_FEEDS).join(", ")}`);
  const c: Command = { cmd, hl: f.hl, coin, send: !!f.send };
  if (cmd === "set-shrink") {
    if (pos[0] !== "on" && pos[0] !== "off") throw new UsageError("set-shrink takes on or off");
    c.shrink = pos[0] === "on";
  } else if (spec.value) c.value = (cmd === "set-alarm" ? price : positive)(pos[0], `<${spec.value}>`);
  if (cmd === "set-caps") {
    const cap = (k: string) => (f[k] === undefined ? undefined : usdc(positive(f[k], `--${k}`)));
    c.caps = { maxPerRescue: cap("per-rescue"), maxPerHour: cap("per-hour"), maxFeeCap: cap("fee-cap") };
    if (Object.values(c.caps).every((v) => v === undefined))
      throw new UsageError("set-caps needs --per-rescue, --per-hour or --fee-cap");
  }
  if (cmd === "init") {
    c.params = initParams(f, coin);
    c.forceRecipient = !!f["force-recipient"];
  }
  return c;
}

function initParams(f: Record<string, string>, coin: string): ReserveParams {
  if (f.side !== "long" && f.side !== "short") throw new UsageError("--side must be long or short");
  let keeper: PublicKey;
  try {
    keeper = new PublicKey(f.keeper ?? "");
  } catch {
    throw new UsageError("--keeper must be a base58 public key");
  }
  const int = (name: string, dflt: number, max: number) => {
    const n = f[name] === undefined ? dflt : Number(f[name]);
    if (!/^\d+$/.test(f[name] ?? "0") || n > max) throw new UsageError(`--${name} must be an integer 0..${max}`);
    return n;
  };
  const perRescue = f["per-rescue"] === undefined ? DEFAULT_PER_RESCUE_USDC : positive(f["per-rescue"], "--per-rescue");
  return {
    keeper,
    pythFeedId: coinFeed(coin),
    side: f.side === "short" ? SIDE_SHORT : SIDE_LONG,
    alarmPriceE8: e8(price(f.alarm, "--alarm")),
    priceToleranceBps: int("tol-bps", DEFAULTS.priceToleranceBps, U16),
    maxPriceAgeSecs: int("max-age", DEFAULTS.maxPriceAgeSecs, U32),
    maxPerRescue: usdc(perRescue),
    maxPerHour: usdc(f["per-hour"] === undefined ? perRescue * 2 : positive(f["per-hour"], "--per-hour")),
    cooldownSecs: int("cooldown", DEFAULTS.cooldownSecs, U32),
    maxFeeCap: usdc(f["fee-cap"] === undefined ? DEFAULTS.maxFeeUsdc : positive(f["fee-cap"], "--fee-cap")),
    keeperAlarmMoveBps: int("keeper-move-bps", DEFAULTS.keeperAlarmMoveBps, U16),
    shrinkOptIn: !!f.shrink,
  };
}

/** The SDK instruction(s) for a state-changing command, plus a one-line description of the intent. */
export function plan(c: Command, owner: PublicKey, mint: PublicKey) {
  const reserve = reservePda(owner, c.hl, coinFeed(c.coin));
  const v = c.value ?? 0;
  const ownerToken = getAssociatedTokenAddressSync(mint, owner);
  const at = `reserve ${reserve.toBase58()} for ${c.hl} ${c.coin}`;
  const [summary, ix]: [string, TransactionInstruction] =
    c.cmd === "init"
      ? [`create ${at}: ${rules(c.params!)}`, initReserveIx({ owner, hlRecipient: c.hl, params: c.params!, mint })]
      : c.cmd === "deposit"
        ? [`deposit ${v} USDC into ${at}`, depositIx({ owner, reserve, ownerToken, amount: usdc(v), mint })]
        : c.cmd === "withdraw"
          ? [`withdraw ${v} USDC from ${at}`, withdraw({ owner, hlUser: c.hl, coin: c.coin, amountUsdc: v, mint })]
          : c.cmd === "set-alarm"
            ? [`set alarm to ${v} on ${at}`, updateAlarmIx({ signer: owner, reserve, alarmPriceE8: e8(v) })]
            : c.cmd === "set-shrink" || c.cmd === "set-caps"
              ? [`update ${at}: ${rules(c.params!)}`, updateParamsIx({ owner, reserve, params: c.params! })]
              : [`${c.cmd} ${at}`, setPaused({ owner, hlUser: c.hl, coin: c.coin, paused: c.cmd === "pause" })];
  return { summary, ixs: [ix] };
}

const coinOf = (feed: Uint8Array) =>
  Object.keys(PYTH_FEEDS).find((k) => Buffer.from(feedIdBytes(PYTH_FEEDS[k])).equals(Buffer.from(feed))) ?? "unknown";

/** The rules init would set, in one line, so the dry run shows side, alarm and caps before anything is signed. */
const rules = (p: ReserveParams) =>
  `${coinOf(p.pythFeedId)} ${p.side === SIDE_SHORT ? "short" : "long"}, alarm ${Number(p.alarmPriceE8) / 1e8}, ` +
  `keeper ${p.keeper.toBase58()}, per-rescue ${Number(p.maxPerRescue) / 1e6} / per-hour ` +
  `${Number(p.maxPerHour) / 1e6} / fee cap ${Number(p.maxFeeCap) / 1e6} USDC, tol ${p.priceToleranceBps} bps, ` +
  `max age ${p.maxPriceAgeSecs} s, cooldown ${p.cooldownSecs} s, keeper move ${p.keeperAlarmMoveBps} bps, ` +
  `shrink ${p.shrinkOptIn ? "on" : "off"}`;

/** Program, instruction name (from its discriminator) and accounts, so the owner sees what they would sign. */
export function describe(ix: TransactionInstruction): string[] {
  const d = ix.data.subarray(0, 8);
  const name = Object.entries(DISC).find(([, v]) => d.equals(Buffer.from(v)))?.[0] ?? "unknown";
  return [
    `  ${name} on ${ix.programId.toBase58()} (${ix.data.length} data bytes)`,
    ...ix.keys.map((k) => `    ${k.pubkey.toBase58()}${k.isSigner ? " signer" : ""}${k.isWritable ? " writable" : ""}`),
  ];
}

type Reader = Parameters<typeof getReserve>[0];

export async function status(conn: Reader, owner: PublicKey, hl: string, coin: string, log: (s: string) => void) {
  const v = await getReserve(conn, owner, hl, coin);
  if (!v) return log(`no reserve yet at ${reservePda(owner, hl, coinFeed(coin)).toBase58()}`);
  const r = v.account;
  const p = r.params;
  const fields = {
    reserve: v.address.toBase58(),
    vault: v.vault.toBase58(),
    vaultUsdc: v.vaultUsdc,
    owner: r.owner.toBase58(),
    hlRecipient: r.hlRecipient,
    keeper: p.keeper.toBase58(),
    paused: r.paused,
    coin: coinOf(p.pythFeedId),
    side: p.side === SIDE_SHORT ? "short" : "long",
    alarm: Number(p.alarmPriceE8) / 1e8,
    tolBps: p.priceToleranceBps,
    maxAgeSecs: p.maxPriceAgeSecs,
    cooldownSecs: p.cooldownSecs,
    keeperMoveBps: p.keeperAlarmMoveBps,
    perRescue: Number(p.maxPerRescue) / 1e6,
    perHour: Number(p.maxPerHour) / 1e6,
    feeCap: Number(p.maxFeeCap) / 1e6,
    shrink: p.shrinkOptIn,
    rescues: r.rescueCount,
    totalRescued: Number(r.totalRescued) / 1e6,
  };
  for (const [k, val] of Object.entries(fields)) log(`${k}: ${val}`);
}

export interface Deps {
  conn: Reader;
  owner: PublicKey;
  mint: PublicKey;
  sign: (ixs: TransactionInstruction[]) => Promise<string>;
  log: (s: string) => void;
  fetch?: typeof globalThis.fetch;
}

/** The hl address is fixed forever at init, so check it can receive first. Any non-mainnet mint counts as testnet. */
async function preflight(c: Command, d: Deps) {
  let why: string;
  try {
    const r = await checkRecipient(c.hl, { testnet: !d.mint.equals(USDC_MINT_MAINNET), fetch: d.fetch });
    if (r.ok) {
      if (r.note) d.log(`recipient ${r.role}: ${r.note}`);
      return;
    }
    why = r.note;
  } catch (e) {
    why = `recipient check failed: ${(e as Error).message}`;
  }
  if (!c.forceRecipient)
    throw new UsageError(`${c.hl} may not receive the rescue (${why}); --force-recipient to override`);
  d.log(`warning: ${why} (--force-recipient)`);
}

/** update_params writes every param, so set-shrink starts from the reserve's own and changes only the opt-in. */
async function withShrink(c: Command, d: Deps): Promise<ReserveParams> {
  const v = await getReserve(d.conn, d.owner, c.hl, c.coin);
  if (!v)
    throw new UsageError(`no reserve at ${reservePda(d.owner, c.hl, coinFeed(c.coin)).toBase58()}: run init first`);
  return { ...v.account.params, shrinkOptIn: c.shrink! };
}

/** set-caps: the reserve's own params with only the given caps changed (update_params writes every param). */
async function withCaps(c: Command, d: Deps): Promise<ReserveParams> {
  const v = await getReserve(d.conn, d.owner, c.hl, c.coin);
  if (!v)
    throw new UsageError(`no reserve at ${reservePda(d.owner, c.hl, coinFeed(c.coin)).toBase58()}: run init first`);
  const p = v.account.params;
  const { maxPerRescue = p.maxPerRescue, maxPerHour = p.maxPerHour, maxFeeCap = p.maxFeeCap } = c.caps!;
  return { ...p, maxPerRescue, maxPerHour, maxFeeCap };
}

export async function run(argv: string[], d: Deps): Promise<void> {
  const c = parseArgs(argv);
  if (c.cmd === "init") await preflight(c, d);
  if (c.cmd === "set-shrink") c.params = await withShrink(c, d);
  if (c.cmd === "set-caps") c.params = await withCaps(c, d);
  if (c.cmd !== "status") {
    const { summary, ixs } = plan(c, d.owner, d.mint);
    d.log(`${c.send ? "sending" : "dry run (add --send to sign and send)"}: ${summary}`);
    ixs.flatMap(describe).forEach((l) => d.log(l));
    if (!c.send) return;
    d.log(`ok ${await d.sign(ixs)}`);
  }
  await status(d.conn, d.owner, c.hl, c.coin, d.log);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  try {
    parseArgs(argv); // refuse bad input before reading the key or opening a connection
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(1);
  }
  await import("dotenv/config");
  const path = process.env.SOLANA_KEYPAIR_PATH;
  if (!path) throw new Error("SOLANA_KEYPAIR_PATH not set");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
  const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
  await run(argv, {
    conn,
    owner: kp.publicKey,
    mint: process.env.USDC_MINT ? new PublicKey(process.env.USDC_MINT) : USDC_MINT_MAINNET,
    log: console.log,
    sign: (ixs) =>
      sendAndConfirmTransaction(
        conn,
        new Transaction().add(
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          ...ixs,
        ),
        [kp],
      ),
  });
}
