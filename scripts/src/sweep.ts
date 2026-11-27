// Sweep back: move USDC from the trader's HyperCore perps balance to Solana after the position closes.
//   npm run sweep -- 25                              show what would be signed, send nothing
//   npm run sweep -- 25 --send                       trader signs the withdrawal, then the Solana side is finished
//   npm run sweep -- 25 --to reserve --hl 0x..       refill the Talos reserve vault instead of the wallet
//   npm run sweep -- --relay <hyperevm tx> --send [--relay-now]   only the Solana side (fallback relay)
//   add --testnet for HyperCore testnet + Solana devnet (devnet USDC unless USDC_MINT is set)
// Env: HL_MAIN_PRIVATE_KEY (the trader's own key; an agent key cannot sign withdrawals), SOLANA_KEYPAIR_PATH
// (pays the relay, owns the destination), SOLANA_RPC_URL, USDC_MINT, SWEEP_LUT (reuse a lookup table).
import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  AddressLookupTableProgram,
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { USDC_MINT_MAINNET, cctpPdas } from "../../sdk/src/cctp.js";
import { PROGRAM_ID, USDC_MINT_DEVNET, coinFeed, reservePda } from "../../sdk/src/program.js";
import {
  buildReceiveMessage,
  decodeMessage,
  feeRecipientFrom,
  findHyperEvmBurn,
  hookAtaOwner,
  hyperEvmHead,
  irisMessages,
  sweepActionParams,
  usedNoncePda,
} from "../../sdk/src/sweep.js";

/** A relayer finished every mainnet receive we checked; give it this long before relaying ourselves. */
const RELAYER_HEAD_START_S = 45;
const ATTESTATION_POLLS = 240; // 1 s apart
const BURN_POLLS = 60; // 2 s apart
const PRIORITY_MICRO_LAMPORTS = 50_000;

const argv = process.argv.slice(2);
const flag = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (n: string) => argv.includes(`--${n}`);
const testnet = has("testnet");
const conn = new Connection(
  process.env.SOLANA_RPC_URL ?? (testnet ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com"),
  "confirmed",
);
const keypairPath = process.env.SOLANA_KEYPAIR_PATH;
if (!keypairPath) throw new Error("SOLANA_KEYPAIR_PATH not set");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8"))));
const mint = process.env.USDC_MINT
  ? new PublicKey(process.env.USDC_MINT)
  : testnet
    ? USDC_MINT_DEVNET
    : USDC_MINT_MAINNET;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendV0(ixs: TransactionInstruction[], luts: AddressLookupTableAccount[] = []) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs });
  const tx = new VersionedTransaction(msg.compileToV0Message(luts));
  tx.sign([payer]);
  const sig = await conn.sendTransaction(tx);
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return sig;
}

/** The relay is too big for a legacy tx; a lookup table of Circle's fixed accounts makes it fit. */
async function lookupTable(addresses: PublicKey[]): Promise<AddressLookupTableAccount> {
  if (process.env.SWEEP_LUT) {
    const t = (await conn.getAddressLookupTable(new PublicKey(process.env.SWEEP_LUT))).value;
    if (t) return t;
  }
  const authority = { authority: payer.publicKey, payer: payer.publicKey };
  const [create, table] = AddressLookupTableProgram.createLookupTable({
    ...authority,
    recentSlot: await conn.getSlot("finalized"),
  });
  await sendV0([create, AddressLookupTableProgram.extendLookupTable({ ...authority, lookupTable: table, addresses })]);
  console.log(`created lookup table ${table.toBase58()} (set SWEEP_LUT to reuse it)`);
  await sleep(1500); // a new table is usable from the next slot
  const t = (await conn.getAddressLookupTable(table)).value;
  if (!t) throw new Error(`lookup table ${table.toBase58()} not found`);
  return t;
}

async function relay(txHash: string) {
  console.log(`waiting for Circle's attestation of ${txHash} ...`);
  let m;
  for (let i = 0; i < ATTESTATION_POLLS && !m; i++) {
    m = (await irisMessages(txHash, { testnet })).find((x) => x.status === "complete" && x.attestation !== "PENDING");
    if (!m) await sleep(1000);
  }
  if (!m) throw new Error("no attestation after 4 minutes; rerun with --relay later");
  const message = Buffer.from(m.message.slice(2), "hex");
  const attestation = Buffer.from(m.attestation.slice(2), "hex");
  const d = decodeMessage(message);
  console.log(`attested: ${Number(d.amount) / 1e6} USDC (fee ${Number(d.feeExecuted) / 1e6}) -> ${d.mintRecipient}`);
  const nonce = usedNoncePda(message);
  const waitS = has("relay-now") ? 0 : RELAYER_HEAD_START_S;
  for (let i = 0; i <= waitS; i += 3) {
    if (await conn.getAccountInfo(nonce)) return console.log("already received on Solana. Done.");
    if (i < waitS) await sleep(3000);
  }
  console.log("not relayed yet; relaying it ourselves");
  // A sweep's hook names the token account's owner: create the ATA first, as the relayer does. Without that
  // hook the mintRecipient must already exist.
  const ataOwner = hookAtaOwner(d.hook);
  const createAta = ataOwner
    ? [createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, d.mintRecipient, ataOwner, mint)]
    : [];
  const tm = await conn.getAccountInfo(cctpPdas(payer.publicKey, mint).tokenMessenger);
  if (!tm) throw new Error("TokenMessenger account not found");
  const feeRecipient = feeRecipientFrom(Buffer.from(tm.data));
  const ix = buildReceiveMessage({ payer: payer.publicKey, message, attestation, feeRecipient, mint });
  const fixed = ix.keys
    .filter((k) => !k.isSigner && !k.pubkey.equals(d.mintRecipient) && !k.pubkey.equals(nonce))
    .map((k) => k.pubkey);
  const lut = await lookupTable([...new Map(fixed.map((k) => [k.toBase58(), k])).values()]);
  const priority = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS });
  console.log(`received on Solana: ${await sendV0([priority, ...createAta, ix], [lut])}`);
}

if (has("relay")) {
  const hash = flag("relay");
  if (!hash) throw new Error("usage: sweep.ts --relay <hyperevm tx hash> [--relay-now]");
  if (!has("send")) {
    console.log(`dry run: would relay ${hash}; add --send to submit on Solana`);
    process.exit(0);
  }
  await relay(hash);
} else {
  const amount = argv[0];
  if (!amount || isNaN(Number(amount)))
    throw new Error("usage: sweep.ts <amountUsdc> [--to wallet|reserve --hl 0x.. --coin SOL] [--testnet] [--send]");
  let owner = payer.publicKey;
  if (flag("to") === "reserve") {
    const hl = flag("hl") ?? process.env.HL_RECIPIENT;
    const coin = flag("coin");
    if (!hl || !coin) throw new Error("--hl and --coin required with --to reserve");
    owner = reservePda(payer.publicKey, hl, coinFeed(coin));
    // The vault is created by init_reserve, which fails if the ATA already exists: sweeping to an unopened
    // reserve would strand the USDC in an ATA no instruction can sign for.
    if (!(await conn.getAccountInfo(owner))?.owner.equals(PROGRAM_ID))
      throw new Error("reserve not initialized for this --hl; open it first or sweep to the wallet");
  }
  const { recipientTokenAccount, ...action } = sweepActionParams({ owner, amountUsdc: amount, mint });
  console.log({ action, destinationAta: recipientTokenAccount.toBase58(), network: testnet ? "testnet" : "mainnet" });
  if (!has("send")) {
    console.log("dry run: add --send to sign the withdrawal and finish it on Solana");
    process.exit(0);
  }

  const hlKey = process.env.HL_MAIN_PRIVATE_KEY as `0x${string}` | undefined;
  if (!hlKey) throw new Error("HL_MAIN_PRIVATE_KEY not set (the trader's own key; agent keys cannot withdraw)");
  const ex = new ExchangeClient({
    transport: new HttpTransport({ isTestnet: testnet }),
    wallet: privateKeyToAccount(hlKey),
  });
  let from = await hyperEvmHead(testnet);
  const t0 = Date.now();
  await ex.sendToEvmWithData(action);
  console.log(`withdrawal accepted (${((Date.now() - t0) / 1000).toFixed(1)} s); finding the burn on HyperEVM ...`);
  let hash: string | null = null;
  for (let i = 0; i < BURN_POLLS && !hash; i++) {
    const r = await findHyperEvmBurn(recipientTokenAccount, { fromBlock: from, testnet });
    hash = r.hash;
    from = r.head + 1;
    if (!hash) await sleep(2000);
  }
  if (!hash) throw new Error("burn not found on HyperEVM after 2 minutes");
  console.log(`HyperEVM burn ${hash}`);
  await relay(hash);
  console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
