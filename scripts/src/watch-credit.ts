// After a burn: follows it through Circle (Iris), then waits for the HyperCore credit.
// Prints the timestamps for the latency panel and appends one JSON line to docs/rescue-log.jsonl.
//   npm run watch-credit -- <solana signature>
import "dotenv/config";
import { appendFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";
import { IRIS_MAINNET, SOLANA_DOMAIN } from "../../sdk/src/cctp.js";

/** The fields we read from Iris `/v2/messages` (https://developers.circle.com/cctp/concepts/forwarding-service). */
interface IrisMessage {
  status?: string;
  forwardState?: string;
  forwardTxHash?: string;
  delayReason?: string;
  decodedMessage?: { finalityThresholdExecuted?: string; decodedMessageBody?: { feeExecuted?: string } };
}
/** The fields we read from a HyperCore `userNonFundingLedgerUpdates` row. */
interface LedgerUpdate {
  time: number;
  delta?: { type?: string; usdc?: string; amount?: string };
}

const sig = process.argv[2];
if (!sig) throw new Error("pass the Solana signature");
const recipient = (process.env.HL_RECIPIENT ?? "").toLowerCase();
const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0 });
// Without the block time any old deposit would match and the latency would be nonsense.
if (!tx?.blockTime) throw new Error(`burn ${sig} not found yet (or no block time); retry in a few seconds`);
const burnTime = tx.blockTime * 1000;
const started = Date.now();

let msg: IrisMessage | undefined;
while (Date.now() - started < 120_000) {
  const r = await fetch(`${IRIS_MAINNET}/v2/messages/${SOLANA_DOMAIN}?transactionHash=${sig}`);
  if (r.ok) {
    msg = ((await r.json()) as { messages?: IrisMessage[] }).messages?.[0];
    if (msg)
      console.log(
        `iris: status=${msg.status} forwardState=${msg.forwardState ?? "-"} delayReason=${msg.delayReason ?? "-"}`,
      );
    if (msg?.forwardState === "COMPLETE" || msg?.forwardTxHash) break;
    if (msg?.forwardState === "FAILED") {
      console.log("FORWARD FAILED", JSON.stringify(msg));
      break;
    }
  }
  await sleep(1000);
}

/** HyperCore info API: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint */
const HYPERCORE_INFO_URL = "https://api.hyperliquid.xyz/info";
// Ledger delta types a forwarder credit has shown up as on the prototype's runs (it varies with the forward path).
const CREDIT_TYPES = ["send", "deposit", "cDeposit"];
let credit: LedgerUpdate | undefined;
while (Date.now() - started < 180_000) {
  const r = await fetch(HYPERCORE_INFO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "userNonFundingLedgerUpdates", user: recipient, startTime: burnTime - 60_000 }),
  });
  const rows = (await r.json()) as LedgerUpdate[];
  credit = rows.find((u) => u.time >= burnTime - 5_000 && CREDIT_TYPES.includes(u.delta?.type ?? ""));
  if (credit) break;
  await sleep(1000);
}

const out = {
  sig,
  burnTime,
  iris: msg
    ? {
        status: msg.status,
        forwardState: msg.forwardState,
        delayReason: msg.delayReason,
        finalityExecuted: msg.decodedMessage?.finalityThresholdExecuted,
        feeExecuted: msg.decodedMessage?.decodedMessageBody?.feeExecuted,
      }
    : null,
  hlCredit: credit ?? null,
  seconds: credit ? (credit.time - burnTime) / 1000 : null,
};
console.log(JSON.stringify(out, null, 2));
appendFileSync(new URL("../../docs/rescue-log.jsonl", import.meta.url), JSON.stringify(out) + "\n");
if (!credit) {
  console.log("No HyperCore credit seen within 3 minutes. Check the Iris status above.");
  process.exit(1);
}
const credited = credit.delta?.usdc ?? credit.delta?.amount ?? "?";
console.log(`Credited ${credited} USDC to ${recipient} ${out.seconds?.toFixed(1)} s after the burn's block time.`);
