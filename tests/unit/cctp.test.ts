// CCTP V2 encoding: pinned against real mainnet Solana -> HyperCore transfers captured by `npm run verify:cctp`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  buildDepositForBurnWithHook,
  CCTP_FORWARDER_MAINNET,
  decodeDepositForBurnWithHook,
  DEPOSIT_FOR_BURN_WITH_HOOK_DISC,
  encodeHyperCoreHook,
  evmToPubkey,
  FAST_FINALITY,
  HOOK_OFFSET,
  HYPEREVM_DOMAIN,
  maxFeeFor,
  SPOT_DEX,
} from "../../sdk/src/cctp.js";

interface Burn {
  signature: string;
  data: string;
  accounts: string[];
}
const burns = JSON.parse(
  readFileSync(new URL("../fixtures/cctp/mainnet-burns.json", import.meta.url), "utf8"),
) as Burn[];
const ADDR = "0x0a50a2c85c1c2e30109b1477e01aa5a02c4d4ee6";

test("fixture holds several distinct real transfers", () => {
  assert.ok(burns.length >= 3);
  const data = burns.map((b) => Buffer.from(b.data, "hex"));
  assert.ok(new Set(data.map((d) => d.subarray(132, 152).toString("hex"))).size >= 2, "recipients");
  assert.ok(new Set(data.map((d) => d.readBigUInt64LE(8))).size >= 2, "amounts");
});

for (const b of burns) {
  const data = Buffer.from(b.data, "hex");
  const real = b.accounts.map((a) => new PublicKey(a));
  const d = decodeDepositForBurnWithHook(data);
  const recipient = "0x" + d.hook.subarray(32, 52).toString("hex");
  const dex = d.hook.readUInt32BE(52);

  test(`hook bytes match mainnet ${b.signature.slice(0, 12)}`, () => {
    assert.deepEqual(encodeHyperCoreHook(recipient, dex), data.subarray(HOOK_OFFSET, HOOK_OFFSET + 56));
    assert.equal(
      data.subarray(HOOK_OFFSET, HOOK_OFFSET + 24).toString("hex"),
      Buffer.from("cctp-forward").toString("hex").padEnd(48, "0"),
    );
    assert.equal(data.readUInt32BE(HOOK_OFFSET + 24), 0, "version");
    assert.equal(data.readUInt32BE(HOOK_OFFSET + 28), 24, "payload length");
    assert.equal(dex, 0, "perps");
  });

  test(`full rebuild matches mainnet ${b.signature.slice(0, 12)}`, () => {
    const { ix, eventKeypair } = buildDepositForBurnWithHook({
      owner: real[0],
      payer: real[1],
      burnTokenAccount: real[3],
      usdcMint: real[10],
      amount: d.amount,
      maxFee: d.maxFee,
      hlRecipient: recipient,
      dex,
    });
    assert.deepEqual(ix.data, data);
    assert.equal(ix.keys.length, 18);
    ix.keys.forEach((k, i) => {
      if (i !== 11) assert.ok(k.pubkey.equals(real[i]), `account #${i}`);
    });
    assert.ok(ix.keys[11].pubkey.equals(eventKeypair.publicKey));
    const flags = (i: number) => [ix.keys[i].isSigner, ix.keys[i].isWritable];
    assert.deepEqual(flags(0), [true, false], "owner");
    assert.deepEqual(flags(1), [true, true], "payer");
    assert.deepEqual(flags(3), [false, true], "burn token account");
    assert.deepEqual(flags(11), [true, true], "event account");
  });
}

test("discriminator is sha256('global:deposit_for_burn_with_hook')[0..8]", () => {
  const h = createHash("sha256").update("global:deposit_for_burn_with_hook").digest();
  assert.deepEqual(DEPOSIT_FOR_BURN_WITH_HOOK_DISC, h.subarray(0, 8));
});

test("maxFeeFor: ceil((ceil(amount * bps / 1e4) + forward) * 1.2)", () => {
  const F = 247_972n; // Iris forwardFee.high on 2026-11-26
  assert.equal(maxFeeFor(0n, 1, 0n), 0n, "amount 0, no forward fee");
  assert.equal(maxFeeFor(0n, 1, F), 297_567n, "amount 0: ceil(1.2 F)");
  assert.equal(maxFeeFor(1n, 1, 0n), 2n, "1 base unit: protocol fee ceils to 1, then ceil(1.2)");
  assert.equal(maxFeeFor(1n, 1, F), ((1n + F) * 12n + 9n) / 10n);
  assert.equal(maxFeeFor(10_000n, 1, 8n), 11n, "exact multiple: protocol 1, (1 + 8) * 1.2 = 10.8");
  assert.equal(maxFeeFor(10_001n, 1, 8n), 12n, "one more unit bumps protocol to 2");
  assert.equal(maxFeeFor(20_000n, 0.5, 0n), 2n, "0.5 bp of 20 000 is exactly 1");
  assert.equal(maxFeeFor(20_001n, 0.5, 0n), 3n, "0.5 bp ceils to 2");
  assert.equal(maxFeeFor(14_138_170n, 1, 0n), 1_697n, "zero forward fee: ceil(1413.817) = 1414, * 1.2");
  assert.equal(maxFeeFor(10n ** 15n, 1, F), 120_000_297_567n, "1e9 USDC, no overflow");
});

test("evmToPubkey left-pads 12 zero bytes and ignores case", () => {
  const pk = evmToPubkey(CCTP_FORWARDER_MAINNET).toBuffer();
  assert.deepEqual(pk.subarray(0, 12), Buffer.alloc(12));
  assert.equal(pk.subarray(12).toString("hex"), CCTP_FORWARDER_MAINNET.slice(2).toLowerCase());
  assert.ok(evmToPubkey(CCTP_FORWARDER_MAINNET).equals(evmToPubkey(CCTP_FORWARDER_MAINNET.toLowerCase())));
  assert.ok(evmToPubkey(ADDR.slice(2)).equals(evmToPubkey(ADDR)), "0x optional");
});

test("evmToPubkey and encodeHyperCoreHook reject bad addresses", () => {
  for (const bad of ["0x" + "a".repeat(39), "0x" + "a".repeat(41), "0x" + "g".repeat(40), ""]) {
    assert.throws(() => evmToPubkey(bad), /not an EVM address/);
    assert.throws(() => encodeHyperCoreHook(bad), /not an EVM address/);
  }
});

test("encodeHyperCoreHook: mixed case and spot dex", () => {
  assert.deepEqual(encodeHyperCoreHook(ADDR.toUpperCase().replace("0X", "0x")), encodeHyperCoreHook(ADDR));
  assert.equal(encodeHyperCoreHook(ADDR, SPOT_DEX).subarray(52).toString("hex"), "ffffffff");
});

test("decodeDepositForBurnWithHook round-trips our builder and rejects bad data", () => {
  const owner = Keypair.generate().publicKey;
  const { ix } = buildDepositForBurnWithHook({
    owner,
    payer: owner,
    amount: 10_000_000n,
    maxFee: 299_000n,
    hlRecipient: ADDR,
  });
  const d = decodeDepositForBurnWithHook(ix.data);
  assert.equal(d.amount, 10_000_000n);
  assert.equal(d.maxFee, 299_000n);
  assert.equal(d.destinationDomain, HYPEREVM_DOMAIN);
  assert.equal(d.minFinality, FAST_FINALITY);
  assert.ok(d.mintRecipient.equals(evmToPubkey(CCTP_FORWARDER_MAINNET)));
  assert.ok(d.destinationCaller.equals(evmToPubkey(CCTP_FORWARDER_MAINNET)));
  assert.deepEqual(d.hook, encodeHyperCoreHook(ADDR));

  const wrongDisc = Buffer.from(ix.data);
  wrongDisc[0] ^= 1;
  assert.throws(() => decodeDepositForBurnWithHook(wrongDisc), /not depositForBurnWithHook/);
  assert.throws(() => decodeDepositForBurnWithHook(ix.data.subarray(0, 99)), /not depositForBurnWithHook/);
  assert.throws(() => decodeDepositForBurnWithHook(ix.data.subarray(0, 150)), /hook length/);
});

test("test-transfer only broadcasts behind an explicit --send", () => {
  const src = readFileSync(new URL("../../scripts/src/test-transfer.ts", import.meta.url), "utf8");
  assert.match(src, /^const SEND = process\.argv\.includes\("--send"\);$/m);
  assert.equal(src.match(/\bSEND\s*=/g)?.length, 1, "SEND is assigned once");
  const exit = src.indexOf("if (!SEND) {\n  console.log");
  const exitEnd = src.indexOf("process.exit(0);\n}", exit);
  assert.ok(exit > 0 && exitEnd > exit, "dry-run exit present");
  assert.equal(src.match(/sendRawTransaction/g)?.length, 1);
  assert.ok(src.indexOf("sendRawTransaction") > exitEnd, "send only after the dry-run exit");
});
