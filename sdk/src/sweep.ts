// Sweep back: the trader's HyperCore perps balance -> USDC on Solana, after the position closes.
// The trader signs `sendToEvmWithData` (user-signed: an agent key cannot), Circle burns on HyperEVM toward
// domain 5, and anyone submits MessageTransmitterV2.receive_message on Solana (destinationCaller is zero).
// Layouts: circlefin/solana-cctp-contracts (programs/v2, Apache-2.0), circlefin/evm-cctp-contracts
// (src/messages/v2) and Circle's guide "Withdraw USDC from HyperCore to Solana" (https://developers.circle.com/cctp).
import { createHash } from "node:crypto";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  HOOK_MAGIC,
  HYPEREVM_DOMAIN,
  IRIS_MAINNET,
  MESSAGE_TRANSMITTER_V2,
  SOLANA_DOMAIN,
  TOKEN_MESSENGER_MINTER_V2,
  USDC_MINT_MAINNET,
  cctpPdas,
  pda,
} from "./cctp.js";

/** Circle's sandbox attestation API: https://developers.circle.com/cctp/references/cctp-api */
export const IRIS_TESTNET = "https://iris-api-sandbox.circle.com";
/** Public HyperEVM JSON-RPC: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm */
export const HYPEREVM_RPC = {
  mainnet: "https://rpc.hyperliquid.xyz/evm",
  testnet: "https://rpc.hyperliquid-testnet.xyz/evm",
} as const;
/** TokenMessengerV2, same address on every EVM chain: https://developers.circle.com/cctp/evm-smart-contracts */
export const EVM_TOKEN_MESSENGER_V2 = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d";
/**
 * keccak256 of TokenMessengerV2's DepositForBurn event (burnToken and depositor indexed; data starts
 * amount | mintRecipient | destinationDomain): circlefin/evm-cctp-contracts src/v2/TokenMessengerV2.sol.
 */
export const DEPOSIT_FOR_BURN_TOPIC = "0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5";
/** sha256("global:receive_message")[0..8], Anchor's discriminator in the message_transmitter_v2 IDL. */
export const RECEIVE_MESSAGE_DISC = createHash("sha256").update("global:receive_message").digest().subarray(0, 8);
/** TokenMessenger.fee_recipient: disc 8 | denylister, owner, pending_owner 32·3 | version u32 | bump u8. */
export const TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET = 8 + 32 * 3 + 4 + 1;
/** The part of the hook the trader signs: magic 24 | 0x01 (create ATA) | token-account owner 32. */
export const SWEEP_HOOK_LEN = 24 + 1 + 32;
const CREATE_ATA_FLAG = 1;

/** CCTP V2 message offsets (BE), src/messages/v2/MessageV2.sol. */
export const MSG = {
  sourceDomain: 4,
  destDomain: 8,
  nonce: 12,
  sender: 44,
  recipient: 76,
  destCaller: 108,
  finality: 144, // finalityThresholdExecuted (minFinalityThreshold is at 140)
  body: 148,
} as const;
/** Burn-message body offsets (BE, from MSG.body), src/messages/v2/BurnMessageV2.sol. */
export const BURN = { burnToken: 4, mintRecipient: 36, amount: 68, maxFee: 132, feeExecuted: 164, hook: 228 } as const;

const u256 = (b: Buffer) => BigInt("0x" + b.toString("hex"));

// receive_message data: disc 8 | message length u32 LE | message | attestation length u32 LE | attestation.
const RECEIVE_MESSAGE_OFFSET = 8 + 4;

/** Splits receive_message instruction data back into the message and the attestation. */
export function splitReceiveData(data: Buffer) {
  const end = RECEIVE_MESSAGE_OFFSET + data.readUInt32LE(RECEIVE_MESSAGE_OFFSET - 4);
  return { message: data.subarray(RECEIVE_MESSAGE_OFFSET, end), attestation: data.subarray(end + 4) };
}

export function decodeMessage(m: Buffer) {
  const body = m.subarray(MSG.body);
  return {
    sourceDomain: m.readUInt32BE(MSG.sourceDomain),
    destDomain: m.readUInt32BE(MSG.destDomain),
    nonce: m.subarray(MSG.nonce, MSG.sender),
    recipientProgram: new PublicKey(m.subarray(MSG.recipient, MSG.destCaller)),
    destinationCaller: new PublicKey(m.subarray(MSG.destCaller, MSG.destCaller + 32)),
    finalityExecuted: m.readUInt32BE(MSG.finality),
    burnToken: body.subarray(BURN.burnToken, BURN.mintRecipient),
    mintRecipient: new PublicKey(body.subarray(BURN.mintRecipient, BURN.amount)),
    amount: u256(body.subarray(BURN.amount, BURN.amount + 32)),
    feeExecuted: u256(body.subarray(BURN.feeExecuted, BURN.feeExecuted + 32)),
    hook: body.subarray(BURN.hook),
  };
}

/** Exists once a message has been received, which makes the relay idempotent. */
export const usedNoncePda = (message: Buffer) =>
  pda([Buffer.from("used_nonce"), message.subarray(MSG.nonce, MSG.sender)], MESSAGE_TRANSMITTER_V2);

export const feeRecipientFrom = (tokenMessengerData: Buffer) =>
  new PublicKey(
    tokenMessengerData.subarray(TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET, TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET + 32),
  );

/**
 * MessageTransmitterV2.receive_message for a USDC burn: 9 transmitter accounts, then 11 remaining accounts
 * that TokenMessengerMinterV2 handle_receive_*_message reads. Refuses anything not a TMM message to Solana.
 */
export function buildReceiveMessage(p: {
  payer: PublicKey;
  message: Buffer;
  attestation: Buffer;
  feeRecipient: PublicKey;
  mint?: PublicKey;
}): TransactionInstruction {
  const mint = p.mint ?? USDC_MINT_MAINNET;
  const m = decodeMessage(p.message);
  const mt = MESSAGE_TRANSMITTER_V2;
  const tmm = TOKEN_MESSENGER_MINTER_V2;
  if (!m.recipientProgram.equals(tmm)) throw new Error("message is not for TokenMessengerMinterV2");
  if (m.destDomain !== SOLANA_DOMAIN) throw new Error(`message goes to domain ${m.destDomain}, not Solana`);
  const c = cctpPdas(PublicKey.default, mint);
  const remote = Buffer.from(String(m.sourceDomain));
  const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  const keys = [
    { pubkey: p.payer, isSigner: true, isWritable: true },
    { pubkey: p.payer, isSigner: true, isWritable: false }, // caller: anyone, destinationCaller is zero
    ro(pda([Buffer.from("message_transmitter_authority"), tmm.toBuffer()], mt)),
    ro(c.messageTransmitter),
    rw(usedNoncePda(p.message)),
    ro(tmm),
    ro(SystemProgram.programId),
    ro(pda([Buffer.from("__event_authority")], mt)),
    ro(mt),
    ro(c.tokenMessenger),
    ro(pda([Buffer.from("remote_token_messenger"), remote], tmm)),
    ro(c.tokenMinter),
    rw(c.localToken),
    ro(pda([Buffer.from("token_pair"), remote, m.burnToken], tmm)),
    rw(getAssociatedTokenAddressSync(mint, p.feeRecipient, true)),
    rw(m.mintRecipient),
    rw(pda([Buffer.from("custody"), mint.toBuffer()], tmm)),
    ro(TOKEN_PROGRAM_ID),
    ro(c.eventAuthority),
    ro(tmm),
  ];
  const len = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const data = Buffer.concat([
    RECEIVE_MESSAGE_DISC,
    len(p.message.length),
    p.message,
    len(p.attestation.length),
    p.attestation,
  ]);
  return new TransactionInstruction({ programId: mt, keys, data });
}

/** The createATA hook the trader signs; HyperCore prepends its own 60 bytes in the message. */
export function solanaAtaHook(owner: PublicKey): `0x${string}` {
  const b = Buffer.alloc(SWEEP_HOOK_LEN);
  b.write(HOOK_MAGIC, 0, "ascii");
  b[24] = CREATE_ATA_FLAG;
  owner.toBuffer().copy(b, 25);
  return `0x${b.toString("hex")}`;
}

/** The token-account owner a message's createATA hook names, or null when it carries no such hook. */
export function hookAtaOwner(hook: Buffer): PublicKey | null {
  const user = hook.subarray(hook.length - SWEEP_HOOK_LEN);
  if (user.length !== SWEEP_HOOK_LEN || `0x${user.toString("hex")}` !== solanaAtaHook(new PublicKey(user.subarray(25))))
    return null;
  return new PublicKey(user.subarray(25));
}

/**
 * Parameters for the user-signed `sendToEvmWithData` action. The USDC lands in `owner`'s USDC ATA:
 * pass a wallet to withdraw, or the reserve PDA to refill the Talos vault.
 */
export function sweepActionParams(p: {
  owner: PublicKey;
  amountUsdc: number | string;
  fromSpot?: boolean;
  mint?: PublicKey;
}) {
  const ata = getAssociatedTokenAddressSync(p.mint ?? USDC_MINT_MAINNET, p.owner, true);
  return {
    token: "USDC",
    amount: String(p.amountUsdc),
    sourceDex: p.fromSpot ? "spot" : "",
    destinationRecipient: ata.toBase58(),
    addressEncoding: "base58" as const,
    destinationChainId: SOLANA_DOMAIN,
    gasLimit: 200_000,
    data: solanaAtaHook(p.owner),
    recipientTokenAccount: ata,
  };
}

export interface IrisMessage {
  message: string;
  attestation: string;
  status: string;
}

/** Iris messages for a source-chain tx; the attestation reads "PENDING" until it is signed. */
export async function irisMessages(
  txHash: string,
  opts: { testnet?: boolean; sourceDomain?: number } = {},
): Promise<IrisMessage[]> {
  const base = opts.testnet ? IRIS_TESTNET : IRIS_MAINNET;
  const r = await fetch(`${base}/v2/messages/${opts.sourceDomain ?? HYPEREVM_DOMAIN}?transactionHash=${txHash}`);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`iris ${r.status}: ${await r.text()}`);
  return ((await r.json()) as { messages?: IrisMessage[] }).messages ?? [];
}

interface RpcResponse<T> {
  result?: T;
  error?: { code: number; message: string };
}
interface EvmLog {
  data: string;
  transactionHash: string;
}

/** Public RPC rate-limit codes: -32005 (limit exceeded) and HTTP 429. */
const RATE_LIMITED = [-32005, 429];
const MAX_RETRIES = 6;
const LOG_STEP = 50; // blocks per eth_getLogs, small enough for the public RPC
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function evmCall<T>(rpc: string, method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const j = (await r.json().catch(() => ({ error: { code: r.status, message: r.statusText } }))) as RpcResponse<T>;
    if (j.error && RATE_LIMITED.includes(j.error.code) && attempt < MAX_RETRIES) {
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (j.error || j.result === undefined) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
    return j.result;
  }
}

/** Current HyperEVM block; record it before the trader signs so the burn search starts there. */
export async function hyperEvmHead(testnet = false): Promise<number> {
  return Number(await evmCall<string>(HYPEREVM_RPC[testnet ? "testnet" : "mainnet"], "eth_blockNumber", []));
}

/** Finds the HyperEVM burn to Solana whose mintRecipient is `recipientTokenAccount`, from `fromBlock` to head. */
export async function findHyperEvmBurn(
  recipientTokenAccount: PublicKey,
  opts: { fromBlock: number; testnet?: boolean },
): Promise<{ hash: string | null; head: number }> {
  const rpc = HYPEREVM_RPC[opts.testnet ? "testnet" : "mainnet"];
  const head = Number(await evmCall<string>(rpc, "eth_blockNumber", []));
  const want = recipientTokenAccount.toBuffer().toString("hex");
  for (let from = opts.fromBlock; from <= head; from += LOG_STEP) {
    const logs = await evmCall<EvmLog[]>(rpc, "eth_getLogs", [
      {
        address: EVM_TOKEN_MESSENGER_V2,
        topics: [DEPOSIT_FOR_BURN_TOPIC],
        fromBlock: "0x" + from.toString(16),
        toBlock: "0x" + Math.min(head, from + LOG_STEP - 1).toString(16),
      },
    ]);
    for (const l of logs) {
      const d = l.data.slice(2); // 32-byte words: amount | mintRecipient | destinationDomain | ...
      if (parseInt(d.slice(128, 192), 16) === SOLANA_DOMAIN && d.slice(64, 128).toLowerCase() === want)
        return { hash: l.transactionHash, head };
    }
    await sleep(300);
  }
  return { hash: null, head };
}
