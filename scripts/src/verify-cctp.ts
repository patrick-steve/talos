// Checks our depositForBurnWithHook builder against real mainnet Solana -> HyperCore fast transfers (read-only).
// Each transfer's data is decoded, rebuilt with our code, and the data bytes and accounts compared
// (all but #11, the one-off MessageSent event account).
//   npm run verify:cctp -- <sig> [<sig> ...]                 check these
//   npm run verify:cctp -- [--limit 6] [--max-scan 300] [--save tests/fixtures/cctp/mainnet-burns.json]
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { Connection, type PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import {
  buildDepositForBurnWithHook,
  decodeDepositForBurnWithHook,
  decodeHyperCoreHook,
  DEPOSIT_FOR_BURN_WITH_HOOK_DISC,
  FAST_FINALITY,
  HYPEREVM_DOMAIN,
  TOKEN_MESSENGER_MINTER_V2 as TMM,
} from "../../sdk/src/cctp.js";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args.splice(i, 2)[1];
};
const limit = Number(flag("--limit", "6"));
const maxScan = Number(flag("--max-scan", "300"));
const savePath = flag("--save", "");
const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const isBurnData = (d: Uint8Array) => Buffer.from(d.subarray(0, 8)).equals(DEPOSIT_FOR_BURN_WITH_HOOK_DISC);
const counts = { match: 0, diff: 0, cpi: 0, other: 0, missing: 0, unreadable: 0 };
const saved: { signature: string; slot: number; data: string; accounts: string[] }[] = [];

/** Returns true when the transaction held a top-level fast HyperCore burn that we compared. */
function check(sig: string, tx: VersionedTransactionResponse): boolean {
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
  const ix = msg.compiledInstructions.find((ci) => keys.get(ci.programIdIndex)?.equals(TMM) && isBurnData(ci.data));
  if (!ix) {
    const inner = tx.meta?.innerInstructions?.flatMap((g) => g.instructions) ?? [];
    if (inner.some((ci) => keys.get(ci.programIdIndex)?.equals(TMM))) counts.cpi++;
    return false;
  }
  let d, hook;
  try {
    d = decodeDepositForBurnWithHook(ix.data);
    hook = decodeHyperCoreHook(d.hook);
  } catch {
    // malformed data under this discriminator: not a route we compare
  }
  if (!d || !hook || d.destinationDomain !== HYPEREVM_DOMAIN || d.minFinality !== FAST_FINALITY) {
    counts.other++;
    return false;
  }

  const real = ix.accountKeyIndexes.map((i) => keys.get(i) as PublicKey);
  const { recipient, dex } = hook;
  const ours = buildDepositForBurnWithHook({
    owner: real[0],
    payer: real[1],
    burnTokenAccount: real[3],
    usdcMint: real[10],
    amount: d.amount,
    maxFee: d.maxFee,
    hlRecipient: recipient,
    dex,
  }).ix;
  const problems =
    real.length !== ours.keys.length
      ? [`account count ${real.length} vs ${ours.keys.length}`]
      : ours.keys
          .map((k, i) =>
            i === 11 || k.pubkey.equals(real[i]) ? "" : `#${i} ours ${k.pubkey.toBase58()} real ${real[i]}`,
          )
          .filter(Boolean);
  if (!ours.data.equals(Buffer.from(ix.data))) problems.push("data differs");
  const ok = problems.length === 0;
  counts[ok ? "match" : "diff"]++;
  if (ok)
    saved.push({
      signature: sig,
      slot: tx.slot,
      data: Buffer.from(ix.data).toString("hex"),
      accounts: real.map(String),
    });
  const usdc = (n: bigint) => Number(n) / 1e6;
  console.log(
    `${ok ? "MATCH" : "DIFF "} ${sig.slice(0, 16)}… amount ${usdc(d.amount)} maxFee ${usdc(d.maxFee)} dex ${dex}` +
      ` recipient ${recipient}${ok ? "" : " | " + problems.join("; ")}`,
  );
  return true;
}

/** web3.js 1.x reads legacy and v0 transactions only; newer versions are counted and skipped ("unreadable"). */
async function fetchTx(sig: string) {
  try {
    return await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0 });
  } catch (e) {
    if (!String(e).includes("Transaction version")) throw e;
    counts.unreadable++;
    return "unreadable" as const;
  } finally {
    await sleep(250);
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
    const page = await conn.getSignaturesForAddress(TMM, { before, limit: 100 });
    if (!page.length) break;
    before = page[page.length - 1].signature;
    for (const s of page) {
      if (s.err || counts.match + counts.diff >= limit || scanned >= maxScan) continue;
      scanned++;
      const tx = await fetchTx(s.signature);
      if (tx && tx !== "unreadable") check(s.signature, tx);
    }
  }
  console.log(`scanned ${scanned} TokenMessengerMinterV2 transactions`);
}

if (savePath) writeFileSync(savePath, JSON.stringify(saved, null, 2) + "\n");
const checked = counts.match + counts.diff;
console.log(
  `skipped: ${counts.cpi} via CPI, ${counts.other} other routes, ${counts.unreadable} newer tx versions` +
    (counts.missing ? `, ${counts.missing} given signatures not a top-level HyperCore burn` : ""),
);
console.log(`${counts.match}/${checked} MATCH`);
// A given signature we could not read is a failure too; in scan mode unreadable ones are just skipped.
process.exit(counts.diff || counts.missing || (args.length && counts.unreadable) || !counts.match ? 1 : 0);
