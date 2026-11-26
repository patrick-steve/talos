// simulateSigned: the dry-run simulation lets the RPC replace the blockhash, so a lagging node can't fail it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, SystemProgram, Transaction, type VersionedTransaction } from "@solana/web3.js";
import { simulateSigned } from "../../scripts/src/simulate.js";

test("simulateSigned sends the signed tx once, with the blockhash replaced and sigVerify off", async () => {
  const payer = Keypair.generate();
  const other = Keypair.generate();
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: other.publicKey, lamports: 1 }),
    SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: payer.publicKey, lamports: 1 }),
  );
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58(); // any 32 bytes; never sent
  tx.sign(payer, other);

  const calls: [VersionedTransaction, unknown][] = [];
  const result = { context: { slot: 1 }, value: { err: null, logs: [] } };
  const conn = {
    simulateTransaction: async (vtx: VersionedTransaction, config: unknown) => (calls.push([vtx, config]), result),
  } as unknown as Parameters<typeof simulateSigned>[0];

  assert.equal(await simulateSigned(conn, tx), result);
  assert.equal(calls.length, 1);
  const [vtx, config] = calls[0];
  assert.deepEqual(Buffer.from(vtx.message.serialize()), tx.serializeMessage());
  assert.deepEqual(
    vtx.signatures.map((s) => Buffer.from(s)),
    tx.signatures.map((s) => s.signature),
  );
  assert.deepEqual(config, { replaceRecentBlockhash: true, sigVerify: false });
});

test("test-transfer simulates only through simulateSigned", () => {
  // Read, not imported: importing the script would run it.
  const src = readFileSync(new URL("../../scripts/src/test-transfer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /simulateTransaction\(/);
  assert.equal(src.match(/simulateSigned\(conn, tx\)/g)?.length, 1);
});
