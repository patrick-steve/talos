// Checks our sweep relay builder (buildReceiveMessage) against real mainnet HyperEVM -> Solana receives
// (read-only). Each receive is rebuilt with our code, and the data and accounts compared (all but #1, the caller).
//   npm run verify:receive -- <sig> [<sig> ...]                 check these
//   npm run verify:receive -- [--limit 5] [--max-scan 2000] [--save tests/fixtures/cctp/mainnet-receives.json]
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { Connection, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { HYPEREVM_DOMAIN, MESSAGE_TRANSMITTER_V2 as MT, TOKEN_MESSENGER_MINTER_V2 } from "../../sdk/src/cctp.js";
import {
  buildReceiveMessage,
  decodeMessage,
  feeRecipientFrom,
  MSG,
  RECEIVE_MESSAGE_DISC,
} from "../../sdk/src/sweep.js";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args.splice(i, 2)[1];
};
const limit = Number(flag("--limit", "5"));
const maxScan = Number(flag("--max-scan", "2000"));
const savePath = flag("--save", "");
const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RPC_RETRIES = 5;

// receive_message data: disc 8 | message length u32 LE | message | attestation length u32 LE | attestation.
const MESSAGE_OFFSET = 8 + 4;
const tmAddr = PublicKey.findProgramAddressSync([Buffer.from("token_messenger")], TOKEN_MESSENGER_MINTER_V2)[0];
const tm = await conn.getAccountInfo(tmAddr);
if (!tm) throw new Error("TokenMessenger account not found");
const feeRecipient = feeRecipientFrom(Buffer.from(tm.data));

const counts = { match: 0, diff: 0, other: 0, missing: 0, unreadable: 0 };
const saved: { signature: string; slot: number; data: string; accounts: string[] }[] = [];

/** Returns true when the transaction held a top-level receive from HyperEVM that we compared. */
function check(sig: string, tx: VersionedTransactionResponse): boolean {
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
  const ix = msg.compiledInstructions.find(
    (ci) => keys.get(ci.programIdIndex)?.equals(MT) && Buffer.from(ci.data.subarray(0, 8)).equals(RECEIVE_MESSAGE_DISC),
  );
  if (!ix) return false;
  const d = Buffer.from(ix.data);
  const mlen = d.readUInt32LE(8);
  const message = d.subarray(MESSAGE_OFFSET, MESSAGE_OFFSET + mlen);
  if (message.readUInt32BE(MSG.sourceDomain) !== HYPEREVM_DOMAIN) {
    counts.other++;
    return false;
  }
  const attestation = d.subarray(MESSAGE_OFFSET + mlen + 4);
  const real = ix.accountKeyIndexes.map((i) => keys.get(i) as PublicKey);
  const ours = buildReceiveMessage({ payer: real[0], message, attestation, feeRecipient });
  const problems =
    real.length !== ours.keys.length
      ? [`account count ${real.length} vs ${ours.keys.length}`]
      : ours.keys
          .map((k, i) =>
            i === 1 || k.pubkey.equals(real[i]) ? "" : `#${i} ours ${k.pubkey.toBase58()} real ${real[i]}`,
          )
          .filter(Boolean);
  if (!ours.data.equals(d)) problems.push("data differs");
  const ok = problems.length === 0;
  counts[ok ? "match" : "diff"]++;
  if (ok) saved.push({ signature: sig, slot: tx.slot, data: d.toString("hex"), accounts: real.map(String) });
  const m = decodeMessage(message);
  const usdc = (n: bigint) => Number(n) / 1e6;
  console.log(
    `${ok ? "MATCH" : "DIFF "} ${sig.slice(0, 16)}… ${usdc(m.amount)} USDC fee ${usdc(m.feeExecuted)}` +
      ` finality ${m.finalityExecuted} hook ${m.hook.length}B caller ${real[1]}` +
      (ok ? "" : " | " + problems.join("; ")),
  );
  return true;
}

/** The public RPC answers a busy scan with 429s that web3.js gives up on; back off and try again. */
async function retry<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      if (!String(e).includes("429") || attempt >= RPC_RETRIES) throw e;
      await sleep(2000 * 2 ** attempt);
    }
  }
}

/** web3.js 1.x reads legacy and v0 transactions only; newer versions are counted and skipped ("unreadable"). */
async function fetchTx(sig: string) {
  try {
    return await retry(() => conn.getTransaction(sig, { maxSupportedTransactionVersion: 0 }));
  } catch (e) {
    if (!String(e).includes("Transaction version")) throw e;
    counts.unreadable++;
    return "unreadable" as const;
  } finally {
    await sleep(400);
  }
}

if (args.length) {
  for (const sig of args) {
    const tx = await fetchTx(sig);
    if (tx === "unreadable") console.log(`${sig} unreadable tx version`);
    else if (!tx) console.log(`${sig} not found`);
    if (tx !== "unreadable" && (!tx || !check(sig, tx))) counts.missing++;
  }
} else {
  let before: string | undefined;
  let scanned = 0;
  while (counts.match + counts.diff < limit && scanned < maxScan) {
    const page = await retry(() => conn.getSignaturesForAddress(MT, { before, limit: 100 }));
    if (!page.length) break;
    before = page[page.length - 1].signature;
    for (const s of page) {
      if (s.err || counts.match + counts.diff >= limit || scanned >= maxScan) continue;
      scanned++;
      const tx = await fetchTx(s.signature);
      if (tx && tx !== "unreadable") check(s.signature, tx);
    }
  }
  console.log(`scanned ${scanned} MessageTransmitterV2 transactions`);
}

if (savePath) writeFileSync(savePath, JSON.stringify(saved, null, 2) + "\n");
const checked = counts.match + counts.diff;
console.log(
  `skipped: ${counts.other} from other domains, ${counts.unreadable} newer tx versions` +
    (counts.missing ? `, ${counts.missing} given signatures not a top-level HyperEVM receive` : ""),
);
console.log(`${counts.match}/${checked} MATCH`);
// A given signature we could not read is a failure too; in scan mode unreadable ones are just skipped.
process.exit(counts.diff || counts.missing || (args.length && counts.unreadable) || !counts.match ? 1 : 0);
