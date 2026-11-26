// Fresh, fully verified Pyth prices for the rescue. Hermes gives a signed update; the receiver SDK posts it (encoded
// VAA, verify, post update), runs our rescue instruction against the posted account, then closes the accounts.
// Sources: https://docs.pyth.network/price-feeds/use-real-time-data/solana, https://hermes.pyth.network/docs
import { HermesClient } from "@pythnetwork/hermes-client";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import {
  Transaction,
  VersionedTransaction,
  type Connection,
  type Keypair,
  type PublicKey,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";

export const HERMES_URL = "https://hermes.pyth.network";
export const PRIORITY_MICRO_LAMPORTS = 200_000;
const RESCUE_COMPUTE_UNITS = 200_000; // rescue + the CCTP burn CPI; the prototype's budget
const PRICE_DECIMALS = 8; // the program compares prices scaled to 1e8 (programs/talos/src/pyth.rs `to_e8`)

export interface PriceUpdate {
  data: string[]; // base64 accumulator updates, as the receiver posts them
  priceE8: bigint;
  publishTime: number;
}

/** Where the rescue gets its price. Live: Hermes. F-12's sandbox injects a mock. */
export interface PriceSource {
  latest(feedIdHex: string): Promise<PriceUpdate>;
}

/** `price * 10^expo` scaled to 1e8, truncated like the program's `to_e8`. */
export function toE8(price: bigint, expo: number) {
  const shift = expo + PRICE_DECIMALS;
  return shift >= 0 ? price * 10n ** BigInt(shift) : price / 10n ** BigInt(-shift);
}

export function hermesPrice(url = HERMES_URL): PriceSource {
  const hermes = new HermesClient(url);
  return {
    async latest(feedIdHex) {
      const r = await hermes.getLatestPriceUpdates([feedIdHex], { encoding: "base64" });
      const p = r.parsed?.[0]?.price;
      if (!p) throw new Error(`Hermes returned no parsed price for ${feedIdHex}`);
      const raw = BigInt(p.price);
      if (raw <= 0n) throw new Error(`Hermes price ${p.price} is not positive`); // the program rejects it too
      return { data: r.binary.data, priceE8: toE8(raw, p.expo), publishTime: p.publish_time };
    },
  };
}

function walletFor(kp: Keypair) {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T) => sign(tx),
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) => txs.map(sign),
  };
}

/** Posts `updateData` and runs `build(priceUpdateAccount)` in the same flow; returns the tx holding our instruction. */
export async function postWithRescue(o: {
  connection: Connection;
  payer: Keypair;
  feedIdHex: string;
  updateData: string[];
  build: (priceUpdate: PublicKey) => { instruction: TransactionInstruction; signers: Signer[] };
  programId: PublicKey;
}): Promise<{ consumerSig: string; signatures: string[] }> {
  const receiver = new PythSolanaReceiver({ connection: o.connection, wallet: walletFor(o.payer) });
  const builder = receiver.newTransactionBuilder({ closeUpdateAccounts: true });
  await builder.addPostPriceUpdates(o.updateData);
  await builder.addPriceConsumerInstructions(async (getAccount: (feedId: string) => PublicKey) => {
    const { instruction, signers } = o.build(getAccount(o.feedIdHex));
    return [{ instruction, signers, computeUnits: RESCUE_COMPUTE_UNITS }];
  });
  const txs = await builder.buildVersionedTransactions({
    computeUnitPriceMicroLamports: PRIORITY_MICRO_LAMPORTS,
    tightComputeBudget: true,
  });
  const signatures: string[] = [];
  let consumerSig = "";
  for (const [i, { tx, signers }] of txs.entries()) {
    tx.sign([o.payer, ...signers]);
    const sig = await o.connection.sendTransaction(tx, { skipPreflight: true, maxRetries: 3 });
    const res = await o.connection.confirmTransaction(sig, "confirmed");
    if (res.value.err) throw new Error(`pyth flow tx ${i} failed: ${JSON.stringify(res.value.err)} ${sig}`);
    signatures.push(sig);
    if (tx.message.staticAccountKeys.some((k: PublicKey) => k.equals(o.programId))) consumerSig = sig;
  }
  if (!consumerSig) throw new Error("rescue instruction not found in the posted transactions");
  return { consumerSig, signatures };
}
