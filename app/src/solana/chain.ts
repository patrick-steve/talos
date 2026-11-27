// The Solana calls behind the hooks: build a protect / withdraw / pause transaction from the SDK's instruction
// builders, send it through the connected wallet and wait for confirmation, and list an owner's reserves.
// Every instruction targets the SDK's PROGRAM_ID, never an id from the keeper's config (see config.ts).
// Imports sdk/src/program.ts, not the SDK index, whose sweep module needs node:crypto.
import "./buffer.js";
import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  AccountLayout,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  DISC,
  PROGRAM_ID,
  PYTH_FEEDS,
  USDC_MINT_DEVNET,
  USDC_MINT_MAINNET,
  decodeReserve,
  depositIx,
  initReserveIx,
  reservePda,
  setPausedIx,
  updateAlarmIx,
  updateParamsIx,
  vaultAta,
  withdrawIx,
  type ReserveAccount,
  type ReserveParams,
} from "../../../sdk/src/program.js";
import { checkRecipient as hlCheckRecipient } from "../../../sdk/src/recipient.js";
import { GENESIS, coinForFeed, marketFor, type Cluster, type TalosConfig } from "./config.js";
import {
  RESERVE_SPACE,
  TOKEN_ACCOUNT_SPACE,
  alarmCrossed,
  alarmSafer,
  buildReserveParams,
  capsFor,
  explainError,
  fromBaseUnits,
  fundsProblem,
  paramsProblem,
  toBaseUnits,
  type ProtectInput,
} from "./params.js";

/** The Connection calls used here (a test passes a fake with just these). */
export type Rpc = Pick<
  Connection,
  | "getAccountInfo"
  | "getBalance"
  | "getMinimumBalanceForRentExemption"
  | "getProgramAccounts"
  | "getMultipleAccountsInfo"
  | "getLatestBlockhash"
  | "confirmTransaction"
  | "sendRawTransaction"
  | "getGenesisHash"
>;

/**
 * What the hooks need from wallet-adapter's `useWallet()`. Only a signature: the app sends through its own RPC, so a
 * wallet left on another network (Phantom defaults to mainnet) cannot carry a devnet transaction off to mainnet.
 */
export interface Signer {
  publicKey: PublicKey;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

export const mintFor = (c: TalosConfig) => (c.cluster === "devnet" ? USDC_MINT_DEVNET : USDC_MINT_MAINNET);

/** A modest priority fee so the transaction lands when the cluster is busy: 0.05 lamports per compute unit. */
export const PRIORITY_MICROLAMPORTS = 50_000;
// Base fee plus the priority fee at the 1.4M compute-unit ceiling, rounded up: the SOL a send can cost at most.
const FEE_LAMPORTS = 100_000;

/** Refuses a config whose program is not the SDK's (parseConfig already does; this guards a hand-built one). */
function trust(c: TalosConfig) {
  if (c.programId !== PROGRAM_ID.toBase58())
    throw new Error(`the keeper's program ${c.programId} is not the Talos program; refusing to sign`);
}

/**
 * Signs one transaction in the wallet, sends it through the app's own RPC and waits for `confirmed`; a failed or
 * rejected one throws its explained error. Checks the RPC is on the keeper's cluster first, so a devnet reserve is
 * never signed against mainnet or the reverse. The blockhash is fetched just before the wallet prompt. `beforeSend`
 * runs after the signature and before the send; if it throws, the signed transaction is dropped unsent.
 */
export async function send(
  conn: Rpc,
  w: Signer,
  cluster: Cluster,
  ixs: TransactionInstruction[],
  beforeSend?: () => Promise<void>,
): Promise<string> {
  try {
    if ((await conn.getGenesisHash()) !== GENESIS[cluster])
      throw new Error(`the Solana RPC is not on ${cluster}, the keeper's cluster`);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: w.publicKey, blockhash, lastValidBlockHeight }).add(
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }),
      ...ixs,
    );
    const signed = await w.signTransaction(tx);
    await beforeSend?.();
    const signature = await conn.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed" });
    const r = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
    if (r.value.err) throw new Error(`transaction failed: ${JSON.stringify(r.value.err)}`);
    return signature;
  } catch (e) {
    throw new Error(explainError(e));
  }
}

export type ProtectOrder = ProtectInput & { hlUser: `0x${string}` };

export interface ProtectResult {
  sig: string;
  reserve: string;
  /** A new reserve (init_reserve), or a top-up of this wallet's existing one. */
  created: boolean;
  /** The existing reserve was paused, and this transaction resumed it. */
  unpaused: boolean;
  /** The existing reserve's alarm moved toward the mark (it never moves away on a top-up). */
  alarmMoved: boolean;
  /** The mark is already past the reserve's alarm: the keeper may rescue right away. */
  alarmCrossed: boolean;
  /** A top-up past the per-rescue or per-hour cap raised them to the new backup (capsFor; USDC per rescue), else null. */
  capsRaised: { from: number; to: number } | null;
}

/** Why a reserve naming `named` can't be changed here, where the keeper is `ours`. */
export const otherKeeper = (named: PublicKey, ours: PublicKey) =>
  `names keeper ${named.toBase58()}, not this keeper's ${ours.toBase58()}; change it with update_params ` +
  `(npm run reserve) first`;

/** A token account's balance in base units; 0 for none (a vault before its first deposit). */
const balance = (info: { data: Buffer | Uint8Array } | null) => (info ? AccountLayout.decode(info.data).amount : 0n);

export const STALE_RESERVE = "The keeper just moved your alarm. Nothing was sent; try again.";

/**
 * For a transaction carrying update_params: re-reads the reserve after the wallet signed and refuses to send if its
 * params or its last alarm update changed since the transaction was built. Otherwise update_params would write back
 * an alarm the keeper has just moved, re-anchor its band to that old alarm and lock it out for 30 s.
 */
const unchangedSince = (conn: Rpc, reserve: PublicKey, built: ReserveAccount) => async () => {
  const info = await conn.getAccountInfo(reserve, "confirmed");
  const now = info ? decodeReserve(Buffer.from(info.data)) : null;
  const bytes = (p: ReserveParams) => updateParamsIx({ owner: reserve, reserve, params: p }).data.toString("hex");
  if (!now || now.lastAlarmUpdateTs !== built.lastAlarmUpdateTs || bytes(now.params) !== bytes(built.params))
    throw new Error(STALE_RESERVE);
};

/** The reserve's current params with only the caps (and, when given, the alarm) changed; refuses what `validate` would. */
function nextParams(current: ReserveParams, caps: NonNullable<ReturnType<typeof capsFor>>, alarmPriceE8: bigint) {
  const next: ReserveParams = { ...current, ...caps, alarmPriceE8 };
  const bad = paramsProblem(next);
  if (bad) throw new Error(`reserve params refused: ${bad}`);
  return next;
}

/**
 * One transaction. A new reserve: init_reserve + deposit. This wallet's existing reserve for the same address and
 * market: set_paused(false) if it was paused; then, if the new backup (vault + deposit) is over a cap, update_params
 * with the reserve's own params, caps raised to the backup and the alarm moved if safer; else update_alarm only if the
 * new alarm is nearer the mark; then deposit. Refuses a reserve for the other side, or one that names another keeper.
 */
export async function protect(
  conn: Rpc,
  w: Signer,
  c: TalosConfig,
  o: ProtectOrder,
  checkRecipient = hlCheckRecipient,
): Promise<ProtectResult> {
  trust(c);
  const coin = o.coin.toUpperCase();
  const market = marketFor(c, coin);
  if (market.pythFeedId.toLowerCase().replace(/^0x/, "") !== PYTH_FEEDS[coin])
    throw new Error(`the keeper's ${coin} feed is not Pyth's; refusing to sign`);
  const keeper = new PublicKey(c.keeper);
  const params = buildReserveParams({ ...o, coin, keeper });
  if (c.testnetHl) {
    // Circle's testnet forwarder drops credits to an address with no mainnet state, silently (docs/sandbox.md).
    const r = await checkRecipient(o.hlUser, { testnet: true });
    if (!r.ok) throw new Error(`Hyperliquid address ${o.hlUser}: ${r.note}`);
  }
  const owner = w.publicKey;
  const reserve = reservePda(owner, o.hlUser, params.pythFeedId, PROGRAM_ID);
  const info = await conn.getAccountInfo(reserve);
  const existing = info ? decodeReserve(Buffer.from(info.data)) : null;
  if (existing && existing.params.side !== params.side)
    throw new Error(`this wallet's ${coin} reserve for ${o.hlUser} protects the other side; withdraw it first`);
  if (existing && !existing.params.keeper.equals(keeper))
    throw new Error(`this wallet's ${coin} reserve for ${o.hlUser} ${otherKeeper(existing.params.keeper, keeper)}`);
  const mint = existing ? existing.mint : mintFor(c);
  const ownerToken = getAssociatedTokenAddressSync(mint, owner);
  const [token, lamports, vault] = await Promise.all([
    conn.getAccountInfo(ownerToken),
    conn.getBalance(owner),
    existing ? conn.getAccountInfo(vaultAta(reserve, mint)) : null,
  ]);
  const rent = existing
    ? 0
    : (await conn.getMinimumBalanceForRentExemption(RESERVE_SPACE)) +
      (await conn.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SPACE));
  const problem = fundsProblem({
    usdcUnits: token ? AccountLayout.decode(token.data).amount : null,
    neededUnits: params.maxPerRescue,
    lamports,
    rentLamports: rent + FEE_LAMPORTS,
    devnet: c.cluster === "devnet",
  });
  if (problem) throw new Error(problem);
  const unpaused = !!existing?.paused;
  const alarmMoved = !!existing && alarmSafer(existing.params.side, existing.params.alarmPriceE8, params.alarmPriceE8);
  const alarm = existing && !alarmMoved ? existing.params.alarmPriceE8 : params.alarmPriceE8;
  const caps = existing && capsFor(existing.params, balance(vault) + params.maxPerRescue);
  // One update_params carries the caps and the alarm, so the alarm never needs a second instruction. It keeps the
  // current alarm unless the safer rule moved it: update_params re-anchors the keeper's band only on a new alarm.
  const raise = existing && caps ? nextParams(existing.params, caps, alarm) : null;
  const ixs: TransactionInstruction[] = existing
    ? [
        ...(unpaused ? [setPausedIx({ owner, reserve, paused: false, programId: PROGRAM_ID })] : []),
        ...(raise
          ? [updateParamsIx({ owner, reserve, params: raise, programId: PROGRAM_ID })]
          : alarmMoved
            ? [updateAlarmIx({ signer: owner, reserve, alarmPriceE8: alarm, programId: PROGRAM_ID })]
            : []),
      ]
    : [initReserveIx({ owner, hlRecipient: o.hlUser, params, mint, programId: PROGRAM_ID })];
  ixs.push(depositIx({ owner, reserve, ownerToken, amount: params.maxPerRescue, mint, programId: PROGRAM_ID }));
  const sig = await send(
    conn,
    w,
    c.cluster,
    ixs,
    existing && raise ? unchangedSince(conn, reserve, existing) : undefined,
  );
  return {
    sig,
    reserve: reserve.toBase58(),
    created: !existing,
    unpaused,
    alarmMoved,
    alarmCrossed: alarmCrossed(o.side, o.mark, alarm),
    capsRaised:
      existing && raise
        ? { from: fromBaseUnits(existing.params.maxPerRescue), to: fromBaseUnits(raise.maxPerRescue) }
        : null,
  };
}

export interface ReserveView {
  address: PublicKey;
  vault: PublicKey;
  vaultUsdc: number;
  /** The vault balance in base units (vaultUsdc is this / 1e6). */
  vaultUnits: bigint;
  /** The market, from the keeper's config; null for a feed it does not list. */
  coin: string | null;
  account: ReserveAccount;
}

/** The getProgramAccounts filters for `owner`'s reserves: size, Reserve discriminator, owner after it. */
export const reserveFilters = (owner: PublicKey) => [
  { dataSize: RESERVE_SPACE },
  { memcmp: { offset: 0, bytes: Buffer.from(DISC.reserveAccount).toString("base64"), encoding: "base64" as const } },
  { memcmp: { offset: 8, bytes: owner.toBase58() } },
];

/** All reserves `owner` holds under the Talos program, with vault balances, sorted by address. */
export async function listReserves(conn: Rpc, c: TalosConfig, owner: PublicKey): Promise<ReserveView[]> {
  trust(c);
  const found = await conn.getProgramAccounts(PROGRAM_ID, { commitment: "confirmed", filters: reserveFilters(owner) });
  const reserves = found.map((f) => ({ address: f.pubkey, account: decodeReserve(Buffer.from(f.account.data)) }));
  const vaults = reserves.map((r) => vaultAta(r.address, r.account.mint));
  const infos = vaults.length ? await conn.getMultipleAccountsInfo(vaults, "confirmed") : [];
  return reserves
    .map((r, i) => {
      const v = infos[i];
      return {
        ...r,
        vault: vaults[i],
        vaultUsdc: fromBaseUnits(balance(v)),
        vaultUnits: balance(v),
        coin: coinForFeed(c, r.account.params.pythFeedId),
      };
    })
    .sort((a, b) => a.address.toBase58().localeCompare(b.address.toBase58()));
}

/**
 * Owner: USDC back to the wallet, in the reserve's own mint. Re-creates the wallet's token account first if it was
 * closed (idempotent), so a closed account never strands funds.
 */
export async function withdrawFrom(conn: Rpc, w: Signer, c: TalosConfig, reserve: PublicKey, amountUsdc: number) {
  trust(c);
  const amount = toBaseUnits(amountUsdc);
  if (amount === 0n) throw new Error("withdraw more than 0 USDC");
  const info = await conn.getAccountInfo(reserve);
  if (!info || !info.owner.equals(PROGRAM_ID)) throw new Error(`no Talos reserve at ${reserve.toBase58()}`);
  const { owner, mint } = decodeReserve(Buffer.from(info.data));
  if (!owner.equals(w.publicKey)) throw new Error("this reserve belongs to another wallet");
  const ownerToken = getAssociatedTokenAddressSync(mint, w.publicKey);
  return send(conn, w, c.cluster, [
    createAssociatedTokenAccountIdempotentInstruction(w.publicKey, ownerToken, w.publicKey, mint),
    withdrawIx({ owner: w.publicKey, reserve, ownerToken, amount, mint, programId: PROGRAM_ID }),
  ]);
}

/** Owner: stop or resume rescues. Withdrawals work either way. */
export async function pause(conn: Rpc, w: Signer, c: TalosConfig, reserve: PublicKey, paused: boolean) {
  trust(c);
  return send(conn, w, c.cluster, [setPausedIx({ owner: w.publicKey, reserve, paused, programId: PROGRAM_ID })]);
}

/**
 * Owner: raise per-rescue to the whole backup and per-hour to it plus its fee room (capsFor), with one update_params that keeps every other param (the
 * alarm included, so the keeper's band is not re-anchored). Never lowers a cap; refuses when they already cover it.
 */
export async function raiseCaps(conn: Rpc, w: Signer, c: TalosConfig, reserve: PublicKey) {
  trust(c);
  const info = await conn.getAccountInfo(reserve);
  if (!info || !info.owner.equals(PROGRAM_ID)) throw new Error(`no Talos reserve at ${reserve.toBase58()}`);
  const built = decodeReserve(Buffer.from(info.data));
  const { owner, mint, params } = built;
  if (!owner.equals(w.publicKey)) throw new Error("this reserve belongs to another wallet");
  const keeper = new PublicKey(c.keeper);
  if (!params.keeper.equals(keeper)) throw new Error(`this reserve ${otherKeeper(params.keeper, keeper)}`);
  const caps = capsFor(params, balance(await conn.getAccountInfo(vaultAta(reserve, mint))));
  if (!caps) throw new Error("The caps already cover the whole backup.");
  const next = nextParams(params, caps, params.alarmPriceE8);
  return send(
    conn,
    w,
    c.cluster,
    [updateParamsIx({ owner, reserve, params: next, programId: PROGRAM_ID })],
    unchangedSince(conn, reserve, built),
  );
}
