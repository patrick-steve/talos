// B-04: one hand-built CCTP V2 fast transfer from a Solana wallet to a HyperCore perps balance.
// Dry run by default: builds, signs and simulates. Only an explicit --send broadcasts (the user runs that).
//   npm run test-transfer              # simulate
//   npm run test-transfer -- --send    # really send
import "dotenv/config";
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, Connection, Keypair, Transaction } from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildDepositForBurnWithHook, quoteMaxFee, USDC_MINT_MAINNET } from "../../sdk/src/cctp.js";
import { simulateSigned } from "./simulate.js";

const SEND = process.argv.includes("--send");
const rpc = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const keypairPath = process.env.SOLANA_KEYPAIR_PATH;
const recipient = process.env.HL_RECIPIENT ?? "";
const amountUsdc = Number(process.env.AMOUNT_USDC ?? "10");
if (!keypairPath) throw new Error("set SOLANA_KEYPAIR_PATH in .env");
if (!/^0x[0-9a-fA-F]{40}$/.test(recipient) || /^0x0{40}$/.test(recipient)) throw new Error("set HL_RECIPIENT in .env");
// Capped so a typo cannot move real money: this script is a smoke test, not the rescue path.
if (!(amountUsdc > 0 && amountUsdc <= 50)) throw new Error("AMOUNT_USDC must be above 0 and at most 50");

const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8"))));
const conn = new Connection(rpc, "confirmed");
const amount = BigInt(Math.round(amountUsdc * 1e6));

const ata = getAssociatedTokenAddressSync(USDC_MINT_MAINNET, kp.publicKey);
const bal = (await getAccount(conn, ata)).amount;
if (bal < amount) throw new Error(`USDC balance ${Number(bal) / 1e6} < ${amountUsdc}`);

const fee = await quoteMaxFee(amount);
const { ix, eventKeypair } = buildDepositForBurnWithHook({
  owner: kp.publicKey,
  payer: kp.publicKey,
  amount,
  maxFee: fee.maxFee,
  hlRecipient: recipient,
});
// 250k CU is headroom over the burn (the simulation below prints the real CU). 50k microLamports/CU is the
// prototype's priority fee everywhere; at the full limit it costs 12 500 lamports (0.0000125 SOL).
const tx = new Transaction().add(
  ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
  ix,
);
tx.feePayer = kp.publicKey;
tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
tx.sign(kp, eventKeypair);

console.log({
  from: kp.publicKey.toBase58(),
  hlRecipient: recipient,
  amountUsdc,
  feeBps: fee.bps,
  forwardFeeHigh: Number(fee.forwardFeeHigh) / 1e6,
  maxFee: Number(fee.maxFee) / 1e6,
  eventAccount: eventKeypair.publicKey.toBase58(),
});

const sim = await simulateSigned(conn, tx);
console.log(
  "simulation:",
  sim.value.err ? `FAILED ${JSON.stringify(sim.value.err)}` : "ok",
  `CU ${sim.value.unitsConsumed}`,
);
for (const l of sim.value.logs ?? []) console.log("  ", l);
if (sim.value.err) process.exit(1);

if (!SEND) {
  console.log("\nSimulation only. Re-run with --send to broadcast.");
  process.exit(0);
}

const t0 = Date.now();
const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
await conn.confirmTransaction(sig, "confirmed");
console.log(`\nsent ${sig} (confirmed in ${((Date.now() - t0) / 1000).toFixed(1)} s)\nhttps://solscan.io/tx/${sig}`);
console.log(`Now run: npm run watch-credit -- ${sig}`);
