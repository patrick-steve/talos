// Smoke test for the LiteSVM harness: Circle's CCTP V2 and the talos program load, and failures carry their code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  FIXTURES,
  MT_V2,
  PROGRAM_ID,
  TMM_V2,
  USDC_MINT,
  createSvm,
  expectErrorCode,
  type Network,
} from "../helpers/svm.js";

/** Anchor's InstructionFallbackNotFound: no instruction matches the 8-byte discriminator. */
const INSTRUCTION_FALLBACK_NOT_FOUND = 101;

test("talos program loads", () => {
  const h = createSvm();
  assert.equal(h.svm.getAccount(PROGRAM_ID)?.executable, true);
});

for (const network of ["mainnet", "devnet"] as const satisfies Network[]) {
  test(`loads Circle CCTP V2 on ${network}`, () => {
    const h = createSvm({ network, programSo: null });
    assert.equal(h.svm.getAccount(TMM_V2)?.executable, true);
    assert.equal(h.svm.getAccount(MT_V2)?.executable, true);
    assert.equal(h.svm.getAccount(PROGRAM_ID), null, "programSo: null skips talos");
    for (const name of ["message_transmitter", "usdc_mint"]) {
      const f = JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES[network]), "utf8"));
      const a = h.svm.getAccount(new PublicKey(f.pubkey));
      assert.equal(a?.owner.toBase58(), f.owner, name);
      assert.equal(a?.data.length, Buffer.from(f.data, "base64").length, name);
    }
    const holder = Keypair.generate().publicKey;
    const ata = getAssociatedTokenAddressSync(USDC_MINT[network], holder);
    h.setTokenAccount(ata, holder, 1_234_567n);
    assert.equal(h.tokenBalance(ata), 1_234_567n);
  });
}

test("valid tx succeeds", () => {
  const h = createSvm({ programSo: null });
  const [from, to] = [Keypair.generate(), Keypair.generate()];
  h.fundSol(from.publicKey);
  const r = h.send(
    [SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to.publicKey, lamports: 1_000_000 })],
    [from],
  );
  assert.ok(r.ok, r.err);
  assert.equal(r.code, undefined);
  assert.equal(h.svm.getBalance(to.publicKey), 1_000_000n);
});

test("unknown instruction returns 101", () => {
  const h = createSvm();
  const payer = Keypair.generate();
  h.fundSol(payer.publicKey);
  const ix = new TransactionInstruction({ programId: PROGRAM_ID, keys: [], data: Buffer.alloc(8) });
  const r = h.send([ix], [payer]);
  assert.equal(r.ok, false);
  assert.equal(r.code, INSTRUCTION_FALLBACK_NOT_FOUND);
  assert.match(r.err, /InstructionErrorCustom \{ code: 101 \}/, "code is read from err, not only logs");
  expectErrorCode(r, INSTRUCTION_FALLBACK_NOT_FOUND);
  assert.throws(() => expectErrorCode(r, INSTRUCTION_FALLBACK_NOT_FOUND + 1), /expected custom error 102/);
});

test("clock helpers move unix time", () => {
  const h = createSvm({ programSo: null });
  h.setTime(1_000n);
  h.advance(30);
  assert.equal(h.now(), 1_030n);
});
