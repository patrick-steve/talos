// CCTP V2 fast transfer: Solana USDC -> a HyperCore perps balance, via Circle's CctpForwarder.
// Account order, seeds and discriminator come from Circle's token_messenger_minter_v2 IDL
// (https://github.com/circlefin/solana-cctp-contracts, Apache-2.0).
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { USDC_MINT_MAINNET, evmBytes } from "./program.js";

export { USDC_MINT_MAINNET };

/** https://developers.circle.com/cctp/solana-programs */
export const TOKEN_MESSENGER_MINTER_V2 = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
export const MESSAGE_TRANSMITTER_V2 = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
/** https://developers.circle.com/cctp/supported-domains */
export const SOLANA_DOMAIN = 5;
export const HYPEREVM_DOMAIN = 19;
/** CctpForwarder on HyperEVM: https://developers.circle.com/cctp/references/hypercore-contract-addresses */
export const CCTP_FORWARDER_MAINNET = "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757";
/** Its HyperEVM testnet deployment, the devnet build's destination (same Circle page). */
export const CCTP_FORWARDER_TESTNET = "0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2";
/** Circle's attestation API: https://developers.circle.com/cctp/concepts/fees */
export const IRIS_MAINNET = "https://iris-api.circle.com";
/** min_finality for a fast transfer: https://developers.circle.com/cctp/concepts/finality-and-block-confirmations */
export const FAST_FINALITY = 1000;
/** destinationDex values: https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore */
export const PERPS_DEX = 0;
export const SPOT_DEX = 0xffffffff;
/** Forwarder hook magic (zero-padded to 24 bytes), same page as destinationDex. */
export const HOOK_MAGIC = "cctp-forward";
export const HOOK_LENGTH = 56;
// Byte offsets inside the hook (all BE): magic 24 | version u32 | payload length u32 | recipient 20 | dex u32.
const HOOK_MAGIC_LEN = 24;
export const HOOK_VERSION_OFFSET = 24;
export const HOOK_PAYLOAD_LEN_OFFSET = 28;
export const HOOK_RECIPIENT_OFFSET = 32;
export const HOOK_DEX_OFFSET = 52;
const HOOK_VERSION = 0;
const HOOK_PAYLOAD_LEN = HOOK_LENGTH - HOOK_RECIPIENT_OFFSET; // recipient + dex = 24
/** sha256("global:deposit_for_burn_with_hook")[0..8], Anchor's discriminator for the IDL instruction. */
export const DEPOSIT_FOR_BURN_WITH_HOOK_DISC = Buffer.from([111, 245, 62, 131, 204, 108, 223, 155]);

// Byte offsets of depositForBurnWithHook data (all LE): disc | amount u64 | domain u32 | mint_recipient 32 |
// destination_caller 32 | max_fee u64 | min_finality u32 | hook length u32 | hook.
const AMOUNT_OFFSET = 8;
const DOMAIN_OFFSET = 16;
const MINT_RECIPIENT_OFFSET = 20;
const DESTINATION_CALLER_OFFSET = 52;
const MAX_FEE_OFFSET = 84;
const MIN_FINALITY_OFFSET = 92;
const HOOK_LEN_OFFSET = 96;
export const HOOK_OFFSET = 100;

export const pda = (seeds: (Buffer | Uint8Array)[], program: PublicKey) =>
  PublicKey.findProgramAddressSync(seeds, program)[0];

/** Circle's PDAs for a depositForBurn by `owner` of `mint` to HyperEVM. */
export function cctpPdas(owner: PublicKey, mint: PublicKey = USDC_MINT_MAINNET) {
  const tmm = TOKEN_MESSENGER_MINTER_V2;
  return {
    senderAuthorityPda: pda([Buffer.from("sender_authority")], tmm),
    denylistAccount: pda([Buffer.from("denylist_account"), owner.toBuffer()], tmm),
    messageTransmitter: pda([Buffer.from("message_transmitter")], MESSAGE_TRANSMITTER_V2),
    tokenMessenger: pda([Buffer.from("token_messenger")], tmm),
    remoteTokenMessenger: pda([Buffer.from("remote_token_messenger"), Buffer.from(String(HYPEREVM_DOMAIN))], tmm),
    tokenMinter: pda([Buffer.from("token_minter")], tmm),
    localToken: pda([Buffer.from("local_token"), mint.toBuffer()], tmm),
    eventAuthority: pda([Buffer.from("__event_authority")], tmm),
  };
}

/** 20-byte EVM address -> 32-byte left-padded Solana pubkey form. */
export function evmToPubkey(addr: string): PublicKey {
  return new PublicKey(Buffer.concat([Buffer.alloc(12), evmBytes(addr)]));
}

/**
 * Forwarder hook for HyperCore (56 bytes, BE):
 * "cctp-forward" zero-padded to 24 | version u32 = 0 | length u32 = 24 | recipient 20 bytes | destinationDex u32.
 */
export function encodeHyperCoreHook(recipient: string, dex = PERPS_DEX): Buffer {
  if (dex !== PERPS_DEX && dex !== SPOT_DEX) throw new Error(`dex must be PERPS_DEX or SPOT_DEX, got ${dex}`);
  const b = Buffer.alloc(HOOK_LENGTH);
  b.write(HOOK_MAGIC, 0, "ascii");
  b.writeUInt32BE(HOOK_VERSION, HOOK_VERSION_OFFSET);
  b.writeUInt32BE(HOOK_PAYLOAD_LEN, HOOK_PAYLOAD_LEN_OFFSET);
  evmBytes(recipient).copy(b, HOOK_RECIPIENT_OFFSET);
  b.writeUInt32BE(dex, HOOK_DEX_OFFSET);
  return b;
}

/** Reads a HyperCore forwarder hook back, or null if it is not one (wrong size, magic, version or length). */
export function decodeHyperCoreHook(hook: Uint8Array): { recipient: string; dex: number } | null {
  const h = Buffer.from(hook);
  const magic = Buffer.alloc(HOOK_MAGIC_LEN);
  magic.write(HOOK_MAGIC, "ascii");
  if (
    h.length !== HOOK_LENGTH ||
    !h.subarray(0, HOOK_MAGIC_LEN).equals(magic) ||
    h.readUInt32BE(HOOK_VERSION_OFFSET) !== HOOK_VERSION ||
    h.readUInt32BE(HOOK_PAYLOAD_LEN_OFFSET) !== HOOK_PAYLOAD_LEN
  )
    return null;
  return {
    recipient: "0x" + h.subarray(HOOK_RECIPIENT_OFFSET, HOOK_DEX_OFFSET).toString("hex"),
    dex: h.readUInt32BE(HOOK_DEX_OFFSET),
  };
}

/** The unpadded fast fee, ceil(amount * bps / 10_000) + forwardFeeHigh; bps is rounded up to centi-bps. */
export function fastFeeFor(amount: bigint, bps: number, forwardFeeHigh: bigint): bigint {
  const centiBps = BigInt(Math.ceil(bps * 100));
  return (amount * centiBps + 999_999n) / 1_000_000n + forwardFeeHigh;
}

/**
 * maxFee = ceil(fastFeeFor(...) * 1.2), integer math only, so the quote never drops below the fast fee.
 * Too low does not fail: Circle silently runs a ~28 s standard transfer instead of a fast one.
 */
export function maxFeeFor(amount: bigint, bps: number, forwardFeeHigh: bigint): bigint {
  return (fastFeeFor(amount, bps, forwardFeeHigh) * 12n + 9n) / 10n;
}

/** Iris's view of one Solana burn: whether Circle forwarded it to HyperCore, its HyperEVM forward tx and its fee. */
export interface ForwardStatus {
  state?: string; // forwardState: PENDING, COMPLETE, FAILED
  txHash?: string;
  feeExecuted?: bigint;
}

interface IrisMessage {
  forwardState?: string;
  forwardTxHash?: string;
  decodedMessage?: { decodedMessageBody?: { feeExecuted?: string } };
}

/** Polls nothing: one read of `/v2/messages` for a Solana burn. Null until Iris has seen it (or on a failed read). */
export async function forwardStatus(sig: string, iris = IRIS_MAINNET): Promise<ForwardStatus | null> {
  const res = await fetch(`${iris}/v2/messages/${SOLANA_DOMAIN}?transactionHash=${sig}`).catch(() => null);
  if (!res?.ok) return null;
  const m = ((await res.json()) as { messages?: IrisMessage[] }).messages?.[0];
  if (!m) return null;
  const fee = m.decodedMessage?.decodedMessageBody?.feeExecuted;
  return { state: m.forwardState, txHash: m.forwardTxHash, feeExecuted: fee === undefined ? undefined : BigInt(fee) };
}

/** One row of Iris `/v2/burn/USDC/fees`; `forwardFee` is `{low, med, high}` today, a number in older responses. */
interface IrisFeeRow {
  finalityThreshold: number;
  minimumFee: number;
  forwardFee?: number | { high?: number };
}

export interface FeeQuote {
  bps: number;
  forwardFeeHigh: bigint;
  maxFee: bigint;
}

/** Quotes the fast-transfer fee for `amount` from Iris. Throws rather than guess a (silently slow) low fee. */
export async function quoteMaxFee(amount: bigint, iris = IRIS_MAINNET): Promise<FeeQuote> {
  const url = `${iris}/v2/burn/USDC/fees/${SOLANA_DOMAIN}/${HYPEREVM_DOMAIN}?forward=true&hyperCoreDeposit=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Iris fee quote failed: ${res.status} ${await res.text()}`);
  const rows = (await res.json()) as IrisFeeRow[];
  const fast = rows.find((r) => Number(r.finalityThreshold) === FAST_FINALITY);
  if (!fast) throw new Error(`no fast fee row in ${JSON.stringify(rows)}`);
  const forward = typeof fast.forwardFee === "number" ? fast.forwardFee : fast.forwardFee?.high;
  if (forward === undefined) throw new Error(`no forwardFee in ${JSON.stringify(fast)}`);
  const bps = Number(fast.minimumFee);
  const forwardFeeHigh = BigInt(Math.ceil(Number(forward)));
  return { bps, forwardFeeHigh, maxFee: maxFeeFor(amount, bps, forwardFeeHigh) };
}

export interface BurnArgs {
  owner: PublicKey; // owns the USDC token account (a wallet now, the vault PDA later)
  payer: PublicKey; // pays rent for the MessageSent event account (~0.003 SOL, reclaimable after 5 days)
  burnTokenAccount?: PublicKey;
  amount: bigint; // USDC base units (6 decimals)
  maxFee: bigint;
  hlRecipient: string; // HyperCore address to credit
  usdcMint?: PublicKey;
  dex?: number; // PERPS_DEX (default) or SPOT_DEX
}

/** Returns the instruction and the fresh event keypair, which must also sign. */
export function buildDepositForBurnWithHook(a: BurnArgs): { ix: TransactionInstruction; eventKeypair: Keypair } {
  const mint = a.usdcMint ?? USDC_MINT_MAINNET;
  const tmm = TOKEN_MESSENGER_MINTER_V2;
  const burnTokenAccount = a.burnTokenAccount ?? getAssociatedTokenAddressSync(mint, a.owner, true);
  const forwarder = evmToPubkey(CCTP_FORWARDER_MAINNET).toBuffer();
  const hook = encodeHyperCoreHook(a.hlRecipient, a.dex ?? PERPS_DEX);
  const eventKeypair = Keypair.generate();

  const data = Buffer.alloc(HOOK_OFFSET + hook.length);
  DEPOSIT_FOR_BURN_WITH_HOOK_DISC.copy(data, 0);
  data.writeBigUInt64LE(a.amount, AMOUNT_OFFSET);
  data.writeUInt32LE(HYPEREVM_DOMAIN, DOMAIN_OFFSET);
  forwarder.copy(data, MINT_RECIPIENT_OFFSET);
  forwarder.copy(data, DESTINATION_CALLER_OFFSET);
  data.writeBigUInt64LE(a.maxFee, MAX_FEE_OFFSET);
  data.writeUInt32LE(FAST_FINALITY, MIN_FINALITY_OFFSET);
  data.writeUInt32LE(hook.length, HOOK_LEN_OFFSET);
  hook.copy(data, HOOK_OFFSET);

  const k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const c = cctpPdas(a.owner, mint);
  const keys = [
    k(a.owner, false, true),
    k(a.payer, true, true),
    k(c.senderAuthorityPda),
    k(burnTokenAccount, true),
    k(c.denylistAccount),
    k(c.messageTransmitter, true),
    k(c.tokenMessenger),
    k(c.remoteTokenMessenger),
    k(c.tokenMinter),
    k(c.localToken, true),
    k(mint, true),
    k(eventKeypair.publicKey, true, true),
    k(MESSAGE_TRANSMITTER_V2),
    k(tmm),
    k(TOKEN_PROGRAM_ID),
    k(SystemProgram.programId),
    k(c.eventAuthority),
    k(tmm),
  ];
  return { ix: new TransactionInstruction({ programId: tmm, keys, data }), eventKeypair };
}

export interface DecodedBurn {
  amount: bigint;
  destinationDomain: number;
  mintRecipient: PublicKey;
  destinationCaller: PublicKey;
  maxFee: bigint;
  minFinality: number;
  hook: Buffer;
}

/** Parses depositForBurnWithHook instruction data. Throws on a wrong discriminator or truncated data. */
export function decodeDepositForBurnWithHook(data: Uint8Array): DecodedBurn {
  const d = Buffer.from(data);
  if (d.length < HOOK_OFFSET || !d.subarray(0, 8).equals(DEPOSIT_FOR_BURN_WITH_HOOK_DISC))
    throw new Error("not depositForBurnWithHook data");
  const hookLen = d.readUInt32LE(HOOK_LEN_OFFSET);
  if (d.length !== HOOK_OFFSET + hookLen) throw new Error(`hook length ${hookLen} does not fit ${d.length} bytes`);
  return {
    amount: d.readBigUInt64LE(AMOUNT_OFFSET),
    destinationDomain: d.readUInt32LE(DOMAIN_OFFSET),
    mintRecipient: new PublicKey(d.subarray(MINT_RECIPIENT_OFFSET, DESTINATION_CALLER_OFFSET)),
    destinationCaller: new PublicKey(d.subarray(DESTINATION_CALLER_OFFSET, MAX_FEE_OFFSET)),
    maxFee: d.readBigUInt64LE(MAX_FEE_OFFSET),
    minFinality: d.readUInt32LE(MIN_FINALITY_OFFSET),
    hook: d.subarray(HOOK_OFFSET),
  };
}
