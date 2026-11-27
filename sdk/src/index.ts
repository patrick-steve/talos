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
  coinFeed,
  decodeReserve,
  depositIx,
  evmBytes,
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
  const pythFeedId = coinFeed(coin);
  if (!(o.liqPx > 0) || !(o.depositUsdc > 0)) throw new Error("liqPx and depositUsdc must be positive");
  const reserve = reservePda(o.owner, o.hlUser, pythFeedId, programId);
  const alarmPrice = alarmPriceFromLiq(o.side, o.liqPx, floorFor(coin));
  const alarmPriceE8 = BigInt(Math.round(alarmPrice * 1e8));
  const maxPerRescue = usdc(o.perRescueUsdc ?? o.depositUsdc);
  const params: ReserveParams = {
    keeper: o.keeper,
    pythFeedId,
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
    // The address pins the coin but not the side: re-aiming a reserve set up for the other side would fire at once.
    const p = decodeReserve(Buffer.from(existing.data)).params;
    if (p.side !== params.side)
      throw new Error(`reserve for ${o.hlUser} ${coin} protects the other side; change it with updateParamsIx`);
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

/** Reads a reserve and its vault balance, or null if the trader hasn't protected this address and coin yet. */
export async function getReserve(
  conn: Reader,
  owner: PublicKey,
  hlUser: string,
  coin: string,
  o: { programId?: PublicKey } = {},
): Promise<ReserveView | null> {
  const address = reservePda(owner, hlUser, coinFeed(coin), o.programId ?? PROGRAM_ID);
  const a = await conn.getAccountInfo(address);
  if (!a) return null;
  const account = decodeReserve(Buffer.from(a.data));
  const vault = vaultAta(address, account.mint);
  const v = await conn.getAccountInfo(vault);
  const vaultUsdc = v ? Number(AccountLayout.decode(Buffer.from(v.data)).amount) / 1e6 : 0;
  return { address, vault, vaultUsdc, account };
}

/** Owner: take USDC back out. Works while paused, so pausing never locks the trader's money. */
export function withdraw(o: Target & { owner: PublicKey; hlUser: string; coin: string; amountUsdc: number }) {
  const mint = o.mint ?? USDC_MINT_MAINNET;
  const programId = o.programId ?? PROGRAM_ID;
  return withdrawIx({
    owner: o.owner,
    reserve: reservePda(o.owner, o.hlUser, coinFeed(o.coin), programId),
    ownerToken: getAssociatedTokenAddressSync(mint, o.owner),
    amount: usdc(o.amountUsdc),
    mint,
    programId,
  });
}

/** Owner: stop or resume rescues. */
export function setPaused(o: {
  owner: PublicKey;
  hlUser: string;
  coin: string;
  paused: boolean;
  programId?: PublicKey;
}) {
  const programId = o.programId ?? PROGRAM_ID;
  return setPausedIx({
    owner: o.owner,
    reserve: reservePda(o.owner, o.hlUser, coinFeed(o.coin), programId),
    paused: o.paused,
    programId,
  });
}

export interface RescueNotice {
  signature: string;
  /** The reserve that paid: one per market, so a SOL and a BTC rescue to one address tell apart here. */
  reserve: PublicKey;
  hlRecipient: string;
  amountUsdc: number;
  maxFeeUsdc: number;
  price: number;
  alarmPrice: number;
  rescueCount: number;
}

/**
 * Calls `cb` for every confirmed rescue (only those for `hlUser` and `reserve` when given). Returns an unsubscribe
 * function.
 * Websocket logs can drop: fine for a notification, not for accounting.
 */
export function onRescue(
  conn: Pick<Connection, "onLogs" | "removeOnLogsListener">,
  cb: (r: RescueNotice) => void,
  o: { hlUser?: string; reserve?: PublicKey; programId?: PublicKey } = {},
) {
  const want = o.hlUser && "0x" + evmBytes(o.hlUser).toString("hex");
  const id = conn.onLogs(
    o.programId ?? PROGRAM_ID,
    (l) => {
      if (l.err) return;
      for (const e of parseRescueSent(l.logs)) {
        if (want && e.hlRecipient !== want) continue;
        if (o.reserve && !e.reserve.equals(o.reserve)) continue;
        cb({
          signature: l.signature,
          reserve: e.reserve,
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
