// Client for the talos program: PDAs, Borsh encoding, instruction builders, account and event decoding.
// Hand-written against target/idl/talos.json (discriminators copied from it), so it needs no Anchor TS package.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
// cctp.ts imports evmBytes and the mint from here; the cycle is safe because both sides only use them inside functions.
import { MESSAGE_TRANSMITTER_V2, TOKEN_MESSENGER_MINTER_V2, cctpPdas } from "./cctp.js";

export const PROGRAM_ID = new PublicKey("G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY");
/** Circle USDC mints: https://developers.circle.com/stablecoins/usdc-contract-addresses */
export const USDC_MINT_MAINNET = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
export const USDC_MINT_DEVNET = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
export const SIDE_LONG = 0;
export const SIDE_SHORT = 1;

/** `ReserveError` codes (Anchor numbers them 6000 + variant index, programs/talos/src/errors.rs). */
export const ERR = {
  InvalidParams: 6000,
  InvalidRecipient: 6001,
  NotKeeper: 6002,
  NotOwnerOrKeeper: 6003,
  Paused: 6004,
  ZeroAmount: 6005,
  OverRescueCap: 6006,
  OverHourlyCap: 6007,
  InsufficientReserve: 6008,
  FeeTooHigh: 6009,
  Cooldown: 6010,
  InvalidPriceAccount: 6011,
  PriceNotFullyVerified: 6012,
  WrongPriceFeed: 6013,
  StalePrice: 6014,
  InvalidPrice: 6015,
  AlarmNotCrossed: 6016,
  AlarmMoveTooLarge: 6017,
  WrongProgram: 6018,
  Overflow: 6019,
  SandboxOnly: 6020,
  FeeOverAmountShare: 6021,
  FeedIdImmutable: 6022,
} as const;

/** Anchor discriminators: sha256("global:<ix>"), sha256("account:<Account>") and sha256("event:RescueSent"), [..8]. */
export const DISC = {
  initReserve: [138, 245, 71, 225, 153, 4, 3, 43],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
  updateParams: [108, 178, 190, 95, 94, 203, 116, 20],
  setPaused: [91, 60, 125, 192, 176, 225, 166, 218],
  updateAlarm: [54, 159, 40, 138, 119, 122, 202, 92],
  rescue: [42, 111, 16, 88, 147, 101, 209, 62],
  sandboxSetPrice: [164, 0, 222, 45, 126, 71, 10, 233],
  reserveAccount: [43, 242, 204, 202, 26, 247, 59, 127],
  mockPriceAccount: [2, 6, 235, 132, 88, 250, 211, 139],
  rescueSentEvent: [185, 213, 33, 104, 227, 198, 176, 186],
} as const;

export interface ReserveParams {
  keeper: PublicKey;
  pythFeedId: Uint8Array; // 32 bytes
  side: number;
  alarmPriceE8: bigint;
  priceToleranceBps: number;
  maxPriceAgeSecs: number;
  maxPerRescue: bigint;
  maxPerHour: bigint;
  cooldownSecs: number;
  maxFeeCap: bigint;
  keeperAlarmMoveBps: number;
  shrinkOptIn: boolean;
}

export interface ReserveAccount {
  owner: PublicKey;
  hlRecipient: string;
  mint: PublicKey;
  bump: number;
  params: ReserveParams;
  paused: boolean;
  windowStart: bigint;
  windowSpent: bigint;
  lastRescueTs: bigint;
  lastAlarmUpdateTs: bigint;
  rescueCount: number;
  totalRescued: bigint;
  alarmAnchorE8: bigint;
  alarmWindowStart: bigint;
}

// Minimal Borsh writer and reader for the fixed-size types this program uses.
class W {
  private parts: Buffer[] = [];
  private num(size: number, write: (b: Buffer) => void) {
    const b = Buffer.alloc(size);
    write(b);
    this.parts.push(b);
    return this;
  }
  u8 = (v: number) => this.num(1, (b) => b.writeUInt8(v));
  bool = (v: boolean) => this.u8(v ? 1 : 0);
  u16 = (v: number) => this.num(2, (b) => b.writeUInt16LE(v));
  u32 = (v: number) => this.num(4, (b) => b.writeUInt32LE(v));
  u64 = (v: bigint) => this.num(8, (b) => b.writeBigUInt64LE(v));
  bytes(v: Uint8Array, len: number) {
    if (v.length !== len) throw new Error(`expected ${len} bytes, got ${v.length}`);
    this.parts.push(Buffer.from(v));
    return this;
  }
  raw = (v: readonly number[]) => this.bytes(Uint8Array.from(v), v.length);
  done = () => Buffer.concat(this.parts);
}

class R {
  constructor(
    private b: Buffer,
    private o = 0,
  ) {}
  private take<T>(n: number, read: (o: number) => T): T {
    const v = read(this.o);
    this.o += n;
    return v;
  }
  u8 = () => this.take(1, (o) => this.b.readUInt8(o));
  bool = () => this.u8() === 1;
  u16 = () => this.take(2, (o) => this.b.readUInt16LE(o));
  u32 = () => this.take(4, (o) => this.b.readUInt32LE(o));
  u64 = () => this.take(8, (o) => this.b.readBigUInt64LE(o));
  i64 = () => this.take(8, (o) => this.b.readBigInt64LE(o));
  bytes = (n: number) => this.take(n, (o) => Buffer.from(this.b.subarray(o, o + n)));
  pubkey = () => new PublicKey(this.bytes(32));
}

function writeParams(w: W, p: ReserveParams) {
  return w
    .bytes(p.keeper.toBytes(), 32)
    .bytes(p.pythFeedId, 32)
    .u8(p.side)
    .u64(p.alarmPriceE8)
    .u16(p.priceToleranceBps)
    .u32(p.maxPriceAgeSecs)
    .u64(p.maxPerRescue)
    .u64(p.maxPerHour)
    .u32(p.cooldownSecs)
    .u64(p.maxFeeCap)
    .u16(p.keeperAlarmMoveBps)
    .bool(p.shrinkOptIn);
}

function readParams(r: R): ReserveParams {
  return {
    keeper: r.pubkey(),
    pythFeedId: r.bytes(32),
    side: r.u8(),
    alarmPriceE8: r.u64(),
    priceToleranceBps: r.u16(),
    maxPriceAgeSecs: r.u32(),
    maxPerRescue: r.u64(),
    maxPerHour: r.u64(),
    cooldownSecs: r.u32(),
    maxFeeCap: r.u64(),
    keeperAlarmMoveBps: r.u16(),
    shrinkOptIn: r.bool(),
  };
}

export function evmBytes(addr: string): Buffer {
  const hex = addr.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error(`not an EVM address: ${addr}`);
  return Buffer.from(hex, "hex");
}

export function feedIdBytes(feedId: string): Buffer {
  const hex = feedId.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`not a Pyth feed id: ${feedId}`);
  return Buffer.from(hex, "hex");
}

/**
 * Pyth feed ids (hex) for the markets the alarm floors are calibrated for:
 * https://pyth.network/developers/price-feed-ids (Crypto.SOL/USD, Crypto.BTC/USD, Crypto.ETH/USD).
 */
export const PYTH_FEEDS: Record<string, string> = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};

/** The 32-byte Pyth feed id for a supported coin (case-insensitive); throws for any other market. */
export function coinFeed(coin: string): Buffer {
  const key = coin.toUpperCase();
  // hasOwn, so an inherited name like "CONSTRUCTOR" is not a market.
  const feed = Object.hasOwn(PYTH_FEEDS, key) ? PYTH_FEEDS[key] : undefined;
  if (!feed) throw new Error(`no price feed for ${coin}; supported: ${Object.keys(PYTH_FEEDS).join(", ")}`);
  return feedIdBytes(feed);
}

/** One reserve per owner, HyperCore recipient and market: PDA `["reserve", owner, hl_recipient, pyth_feed_id]`. */
export function reservePda(
  owner: PublicKey,
  hlRecipient: string,
  pythFeedId: Uint8Array,
  programId = PROGRAM_ID,
): PublicKey {
  if (pythFeedId.length !== 32) throw new Error(`pyth feed id must be 32 bytes, got ${pythFeedId.length}`);
  const seeds = [Buffer.from("reserve"), owner.toBuffer(), evmBytes(hlRecipient), Buffer.from(pythFeedId)];
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

/** The reserve's USDC vault: its associated token account (the reserve PDA is off-curve). */
export function vaultAta(reserve: PublicKey, mint = USDC_MINT_MAINNET): PublicKey {
  return getAssociatedTokenAddressSync(mint, reserve, true);
}

const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

export function initReserveIx(a: {
  owner: PublicKey;
  hlRecipient: string;
  params: ReserveParams;
  mint?: PublicKey;
  programId?: PublicKey;
}) {
  const programId = a.programId ?? PROGRAM_ID;
  const mint = a.mint ?? USDC_MINT_MAINNET;
  const reserve = reservePda(a.owner, a.hlRecipient, a.params.pythFeedId, programId);
  const data = writeParams(new W().raw(DISC.initReserve).bytes(evmBytes(a.hlRecipient), 20), a.params).done();
  return new TransactionInstruction({
    programId,
    data,
    keys: [
      meta(a.owner, true, true),
      meta(reserve, true),
      meta(mint),
      meta(vaultAta(reserve, mint), true),
      meta(TOKEN_PROGRAM_ID),
      meta(ASSOCIATED_TOKEN_PROGRAM_ID),
      meta(SystemProgram.programId),
    ],
  });
}

export interface MoveArgs {
  owner: PublicKey;
  reserve: PublicKey;
  ownerToken: PublicKey;
  amount: bigint;
  mint?: PublicKey;
  programId?: PublicKey;
}

function moveIx(disc: readonly number[], a: MoveArgs) {
  return new TransactionInstruction({
    programId: a.programId ?? PROGRAM_ID,
    data: new W().raw(disc).u64(a.amount).done(),
    keys: [
      meta(a.owner, false, true),
      meta(a.reserve),
      meta(vaultAta(a.reserve, a.mint), true),
      meta(a.ownerToken, true),
      meta(TOKEN_PROGRAM_ID),
    ],
  });
}
export const depositIx = (a: MoveArgs) => moveIx(DISC.deposit, a);
export const withdrawIx = (a: MoveArgs) => moveIx(DISC.withdraw, a);

export function updateParamsIx(a: {
  owner: PublicKey;
  reserve: PublicKey;
  params: ReserveParams;
  programId?: PublicKey;
}) {
  return new TransactionInstruction({
    programId: a.programId ?? PROGRAM_ID,
    data: writeParams(new W().raw(DISC.updateParams), a.params).done(),
    keys: [meta(a.owner, false, true), meta(a.reserve, true)],
  });
}

export function setPausedIx(a: { owner: PublicKey; reserve: PublicKey; paused: boolean; programId?: PublicKey }) {
  return new TransactionInstruction({
    programId: a.programId ?? PROGRAM_ID,
    data: new W().raw(DISC.setPaused).bool(a.paused).done(),
    keys: [meta(a.owner, false, true), meta(a.reserve, true)],
  });
}

/** Owner: any valid alarm. Keeper: a bounded step at most every 30 s. */
export function updateAlarmIx(a: {
  signer: PublicKey;
  reserve: PublicKey;
  alarmPriceE8: bigint;
  programId?: PublicKey;
}) {
  return new TransactionInstruction({
    programId: a.programId ?? PROGRAM_ID,
    data: new W().raw(DISC.updateAlarm).u64(a.alarmPriceE8).done(),
    keys: [meta(a.signer, false, true), meta(a.reserve, true)],
  });
}

export function decodeReserve(data: Buffer): ReserveAccount {
  if (!data.subarray(0, 8).equals(Buffer.from(DISC.reserveAccount))) throw new Error("not a Reserve account");
  const r = new R(data, 8);
  return {
    owner: r.pubkey(),
    hlRecipient: "0x" + r.bytes(20).toString("hex"),
    mint: r.pubkey(),
    bump: r.u8(),
    params: readParams(r),
    paused: r.bool(),
    windowStart: r.i64(),
    windowSpent: r.u64(),
    lastRescueTs: r.i64(),
    lastAlarmUpdateTs: r.i64(),
    rescueCount: r.u32(),
    totalRescued: r.u64(),
    alarmAnchorE8: r.u64(),
    alarmWindowStart: r.i64(),
  };
}

/** Keeper only. `messageSentEventData` must be a fresh keypair that also signs the transaction. */
export function rescueIx(a: {
  keeper: PublicKey;
  reserve: PublicKey;
  priceUpdate: PublicKey;
  messageSentEventData: PublicKey;
  amount: bigint;
  maxFee: bigint;
  mint?: PublicKey;
  programId?: PublicKey;
}) {
  const mint = a.mint ?? USDC_MINT_MAINNET;
  const c = cctpPdas(a.reserve, mint);
  return new TransactionInstruction({
    programId: a.programId ?? PROGRAM_ID,
    data: new W().raw(DISC.rescue).u64(a.amount).u64(a.maxFee).done(),
    keys: [
      meta(a.keeper, true, true),
      meta(a.reserve, true),
      meta(vaultAta(a.reserve, mint), true),
      meta(mint, true),
      meta(a.priceUpdate),
      meta(a.messageSentEventData, true, true),
      meta(c.senderAuthorityPda),
      meta(c.denylistAccount),
      meta(c.messageTransmitter, true),
      meta(c.tokenMessenger),
      meta(c.remoteTokenMessenger),
      meta(c.tokenMinter),
      meta(c.localToken, true),
      meta(c.eventAuthority),
      meta(MESSAGE_TRANSMITTER_V2),
      meta(TOKEN_MESSENGER_MINTER_V2),
      meta(TOKEN_PROGRAM_ID),
      meta(SystemProgram.programId),
    ],
  });
}

/** Judge sandbox (devnet `sandbox` build only): the reserve's mock price account. */
export const mockPricePda = (reserve: PublicKey, programId = PROGRAM_ID) =>
  PublicKey.findProgramAddressSync([Buffer.from("mock_price"), reserve.toBuffer()], programId)[0];

/** Judge sandbox: owner or keeper sets the mock price; pass `mockPricePda(reserve)` as `priceUpdate` to `rescueIx`. */
export function sandboxSetPriceIx(a: {
  signer: PublicKey;
  reserve: PublicKey;
  priceE8: bigint;
  programId?: PublicKey;
}) {
  const programId = a.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    data: new W().raw(DISC.sandboxSetPrice).u64(a.priceE8).done(),
    keys: [
      meta(a.signer, true, true),
      meta(a.reserve),
      meta(mockPricePda(a.reserve, programId), true),
      meta(SystemProgram.programId),
    ],
  });
}

export interface RescueSent {
  reserve: PublicKey;
  owner: PublicKey;
  hlRecipient: string;
  amount: bigint;
  maxFee: bigint;
  pythPriceE8: bigint;
  pythPublishTime: bigint;
  alarmPriceE8: bigint;
  rescueCount: number;
}

/** Finds and decodes RescueSent events in transaction logs ("Program data: <base64>"). */
export function parseRescueSent(logs: string[]): RescueSent[] {
  return logs.flatMap((l) => {
    const m = /^Program data: (.+)$/.exec(l);
    const b = m ? Buffer.from(m[1], "base64") : Buffer.alloc(0);
    if (!b.subarray(0, 8).equals(Buffer.from(DISC.rescueSentEvent))) return [];
    const r = new R(b, 8);
    return [
      {
        reserve: r.pubkey(),
        owner: r.pubkey(),
        hlRecipient: "0x" + r.bytes(20).toString("hex"),
        amount: r.u64(),
        maxFee: r.u64(),
        pythPriceE8: r.u64(),
        pythPublishTime: r.i64(),
        alarmPriceE8: r.u64(),
        rescueCount: r.u32(),
      },
    ];
  });
}
