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
  vaultAta,
  withdrawIx,
  type ReserveAccount,
} from "../../../sdk/src/program.js";
import { checkRecipient as hlCheckRecipient } from "../../../sdk/src/recipient.js";
import { GENESIS, coinForFeed, marketFor, type Cluster, type TalosConfig } from "./config.js";
import {
  RESERVE_SPACE,
  TOKEN_ACCOUNT_SPACE,
  alarmCrossed,
  alarmSafer,
  buildReserveParams,
  explainError,
  fromBaseUnits,
  fundsProblem,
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
 * never signed against mainnet or the reverse. The blockhash is fetched just before the wallet prompt.
 */
export async function send(conn: Rpc, w: Signer, cluster: Cluster, ixs: TransactionInstruction[]): Promise<string> {
  try {
    if ((await conn.getGenesisHash()) !== GENESIS[cluster])
      throw new Error(`the Solana RPC is not on ${cluster}, the keeper's cluster`);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: w.publicKey, blockhash, lastValidBlockHeight }).add(
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }),
      ...ixs,
    );
    const signed = await w.signTransaction(tx);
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
}

/**
 * One transaction. A new reserve: init_reserve + deposit. This wallet's existing reserve for the same address and
 * market: set_paused(false) if it was paused, update_alarm only if the new alarm is nearer the mark, then deposit.
 * Refuses a reserve for the other side, or one that names a keeper other than the config's.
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
    throw new Error(
      `this wallet's ${coin} reserve for ${o.hlUser} names keeper ${existing.params.keeper.toBase58()}, not this ` +
        `keeper's ${keeper.toBase58()}; change it with update_params (npm run reserve) first`,
    );
  const mint = existing ? existing.mint : mintFor(c);
  const ownerToken = getAssociatedTokenAddressSync(mint, owner);
  const [token, lamports] = await Promise.all([conn.getAccountInfo(ownerToken), conn.getBalance(owner)]);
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
  const ixs: TransactionInstruction[] = existing
    ? [
        ...(unpaused ? [setPausedIx({ owner, reserve, paused: false, programId: PROGRAM_ID })] : []),
        ...(alarmMoved ? [updateAlarmIx({ signer: owner, reserve, alarmPriceE8: alarm, programId: PROGRAM_ID })] : []),
      ]
    : [initReserveIx({ owner, hlRecipient: o.hlUser, params, mint, programId: PROGRAM_ID })];
  ixs.push(depositIx({ owner, reserve, ownerToken, amount: params.maxPerRescue, mint, programId: PROGRAM_ID }));
  const sig = await send(conn, w, c.cluster, ixs);
  return {
    sig,
    reserve: reserve.toBase58(),
    created: !existing,
    unpaused,
    alarmMoved,
    alarmCrossed: alarmCrossed(o.side, o.mark, alarm),
  };
}

export interface ReserveView {
  address: PublicKey;
  vault: PublicKey;
  vaultUsdc: number;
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
        vaultUsdc: v ? fromBaseUnits(AccountLayout.decode(v.data).amount) : 0,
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
