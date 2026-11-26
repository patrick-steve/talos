// Talos SDK: the calls a wallet needs for a "Protect this position" toggle (snippet in README.md, docs/sdk.md).
// Everything here only builds instructions or reads state; the wallet signs. Unaudited.
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { alarmPriceFromLiq, floorFor, type Side } from "./alarm.js";
import {
  PROGRAM_ID,
  SIDE_LONG,
  SIDE_SHORT,
  USDC_MINT_MAINNET,
  decodeReserve,
  depositIx,
  evmBytes,
  feedIdBytes,
  initReserveIx,
  parseRescueSent,
  reservePda,
  setPausedIx,
  updateAlarmIx,
  vaultAta,
  withdrawIx,
  type ReserveAccount,
  type ReserveParams,
} from "./program.js";

export * from "./program.js";
export * from "./cctp.js";
export * from "./alarm.js";
export * from "./sweep.js";
export * from "./recipient.js";
export { PublicKey };

/**
 * Pyth feed ids (hex) for the markets the alarm floors are calibrated for:
 * https://pyth.network/developers/price-feed-ids (Crypto.SOL/USD, Crypto.BTC/USD, Crypto.ETH/USD).
 */
export const PYTH_FEEDS: Record<string, string> = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};

/** Reserve caps `protect` sets unless told otherwise; the reason for each is in docs/sdk.md. */
export const DEFAULTS = {
  priceToleranceBps: 50,
  maxPriceAgeSecs: 60,
  cooldownSecs: 30,
  maxFeeUsdc: 0.5,
  keeperAlarmMoveBps: 1000,
} as const;

type Reader = Pick<Connection, "getAccountInfo">;
interface Target {
  mint?: PublicKey;
  programId?: PublicKey;
}
const usdc = (n: number) => BigInt(Math.round(n * 1e6));

export interface ProtectOptions extends Target {
  owner: PublicKey;
  /** The trader's HyperCore address. Fixed forever for this reserve: rescues can only go here. */
  hlUser: string;
  coin: string;
  side: Side;
  /** Current liquidation price; sets the initial on-chain alarm. The keeper tracks it after. */
  liqPx: number;
  /** The keeper allowed to trigger rescues (it can never redirect funds). */
  keeper: PublicKey;
  depositUsdc: number;
  /** Default: the whole deposit in one lump (partial top-ups lose). */
  perRescueUsdc?: number;
  /** Default: 2 x perRescue. */
  perHourUsdc?: number;
  /** Opt in to "shrink 25% instead of liquidation" when the reserve runs out (needs an agent key). */
  shrink?: boolean;
  maxFeeUsdc?: number;
}

/** Instructions to protect a position: create the reserve if needed (else re-aim its alarm), then deposit. */
export async function protect(conn: Reader, o: ProtectOptions) {
  const programId = o.programId ?? PROGRAM_ID;
  const mint = o.mint ?? USDC_MINT_MAINNET;
  const coin = o.coin.toUpperCase();
  const feed = PYTH_FEEDS[coin];
  if (!feed) throw new Error(`no price feed for ${o.coin}; supported: ${Object.keys(PYTH_FEEDS).join(", ")}`);
  if (!(o.liqPx > 0) || !(o.depositUsdc > 0)) throw new Error("liqPx and depositUsdc must be positive");
  const reserve = reservePda(o.owner, o.hlUser, programId);
  const alarmPrice = alarmPriceFromLiq(o.side, o.liqPx, floorFor(coin));
  const alarmPriceE8 = BigInt(Math.round(alarmPrice * 1e8));
  const maxPerRescue = usdc(o.perRescueUsdc ?? o.depositUsdc);
  const params: ReserveParams = {
    keeper: o.keeper,
    pythFeedId: feedIdBytes(feed),
    side: o.side === "short" ? SIDE_SHORT : SIDE_LONG,
    alarmPriceE8,
    priceToleranceBps: DEFAULTS.priceToleranceBps,
    maxPriceAgeSecs: DEFAULTS.maxPriceAgeSecs,
    maxPerRescue,
    maxPerHour: o.perHourUsdc === undefined ? maxPerRescue * 2n : usdc(o.perHourUsdc),
    cooldownSecs: DEFAULTS.cooldownSecs,
    maxFeeCap: usdc(o.maxFeeUsdc ?? DEFAULTS.maxFeeUsdc),
    keeperAlarmMoveBps: DEFAULTS.keeperAlarmMoveBps,
    shrinkOptIn: !!o.shrink,
  };
  const existing = await conn.getAccountInfo(reserve);
  const created = !existing;
  if (existing) {
    // The reserve is keyed by (owner, hlUser) only: re-aiming another coin's or side's reserve would fire at once.
    const p = decodeReserve(Buffer.from(existing.data)).params;
    if (!Buffer.from(p.pythFeedId).equals(params.pythFeedId) || p.side !== params.side)
      throw new Error(
        `reserve for ${o.hlUser} protects another coin or side; use a different hlUser or updateParamsIx`,
      );
  }
  const instructions: TransactionInstruction[] = [
    created
      ? initReserveIx({ owner: o.owner, hlRecipient: o.hlUser, params, mint, programId })
      : updateAlarmIx({ signer: o.owner, reserve, alarmPriceE8, programId }),
    depositIx({
      owner: o.owner,
      reserve,
      ownerToken: getAssociatedTokenAddressSync(mint, o.owner),
      amount: usdc(o.depositUsdc),
      mint,
      programId,
    }),
  ];
  return { reserve, vault: vaultAta(reserve, mint), alarmPrice, created, instructions };
}

export interface ReserveView {
  address: PublicKey;
  vault: PublicKey;
  vaultUsdc: number;
  account: ReserveAccount;
}

/** Reads a reserve and its vault balance, or null if the trader hasn't protected this address yet. */
export async function getReserve(
  conn: Reader,
  owner: PublicKey,
  hlUser: string,
  o: { programId?: PublicKey } = {},
): Promise<ReserveView | null> {
  const address = reservePda(owner, hlUser, o.programId ?? PROGRAM_ID);
  const a = await conn.getAccountInfo(address);
  if (!a) return null;
  const account = decodeReserve(Buffer.from(a.data));
  const vault = vaultAta(address, account.mint);
  const v = await conn.getAccountInfo(vault);
  const vaultUsdc = v ? Number(AccountLayout.decode(Buffer.from(v.data)).amount) / 1e6 : 0;
  return { address, vault, vaultUsdc, account };
}

/** Owner: take USDC back out. Works while paused, so pausing never locks the trader's money. */
export function withdraw(o: Target & { owner: PublicKey; hlUser: string; amountUsdc: number }) {
  const mint = o.mint ?? USDC_MINT_MAINNET;
  const programId = o.programId ?? PROGRAM_ID;
  return withdrawIx({
    owner: o.owner,
    reserve: reservePda(o.owner, o.hlUser, programId),
    ownerToken: getAssociatedTokenAddressSync(mint, o.owner),
    amount: usdc(o.amountUsdc),
    mint,
    programId,
  });
}

/** Owner: stop or resume rescues. */
export function setPaused(o: { owner: PublicKey; hlUser: string; paused: boolean; programId?: PublicKey }) {
  const programId = o.programId ?? PROGRAM_ID;
  return setPausedIx({
    owner: o.owner,
    reserve: reservePda(o.owner, o.hlUser, programId),
    paused: o.paused,
    programId,
  });
}

export interface RescueNotice {
  signature: string;
  hlRecipient: string;
  amountUsdc: number;
  maxFeeUsdc: number;
  price: number;
  alarmPrice: number;
  rescueCount: number;
}

/**
 * Calls `cb` for every confirmed rescue (only those for `hlUser` when given). Returns an unsubscribe function.
 * Websocket logs can drop: fine for a notification, not for accounting.
 */
export function onRescue(
  conn: Pick<Connection, "onLogs" | "removeOnLogsListener">,
  cb: (r: RescueNotice) => void,
  o: { hlUser?: string; programId?: PublicKey } = {},
) {
  const want = o.hlUser && "0x" + evmBytes(o.hlUser).toString("hex");
  const id = conn.onLogs(
    o.programId ?? PROGRAM_ID,
    (l) => {
      if (l.err) return;
      for (const e of parseRescueSent(l.logs)) {
        if (want && e.hlRecipient !== want) continue;
        cb({
          signature: l.signature,
          hlRecipient: e.hlRecipient,
          amountUsdc: Number(e.amount) / 1e6,
          maxFeeUsdc: Number(e.maxFee) / 1e6,
          price: Number(e.pythPriceE8) / 1e8,
          alarmPrice: Number(e.alarmPriceE8) / 1e8,
          rescueCount: e.rescueCount,
        });
      }
    },
    "confirmed",
  );
  return () => conn.removeOnLogsListener(id);
}
