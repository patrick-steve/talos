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
  decodeHyperCoreHook,
  DEPOSIT_FOR_BURN_WITH_HOOK_DISC,
  encodeHyperCoreHook,
  evmToPubkey,
  FAST_FINALITY,
  HOOK_DEX_OFFSET,
  HOOK_LENGTH,
  HOOK_OFFSET,
  HOOK_PAYLOAD_LEN_OFFSET,
  HOOK_RECIPIENT_OFFSET,
  HOOK_VERSION_OFFSET,
  HYPEREVM_DOMAIN,
  maxFeeFor,
  PERPS_DEX,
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
  const recipients = data.map((d) => decodeHyperCoreHook(decodeDepositForBurnWithHook(d).hook)?.recipient);
  assert.ok(new Set(recipients).size >= 2, "recipients");
  assert.ok(new Set(data.map((d) => d.readBigUInt64LE(8))).size >= 2, "amounts");
});

for (const b of burns) {
  const data = Buffer.from(b.data, "hex");
  const real = b.accounts.map((a) => new PublicKey(a));
  const d = decodeDepositForBurnWithHook(data);
  const hook = data.subarray(HOOK_OFFSET);
  // Read the recipient and dex straight from the real bytes, independent of decodeHyperCoreHook.
  const recipient = "0x" + hook.subarray(HOOK_RECIPIENT_OFFSET, HOOK_DEX_OFFSET).toString("hex");
  const dex = hook.readUInt32BE(HOOK_DEX_OFFSET);

  test(`hook bytes match mainnet ${b.signature.slice(0, 12)}`, () => {
    assert.equal(hook.length, HOOK_LENGTH);
    assert.deepEqual(encodeHyperCoreHook(recipient, dex), hook);
    assert.equal(hook.subarray(0, 24).toString("hex"), Buffer.from("cctp-forward").toString("hex").padEnd(48, "0"));
    assert.equal(hook.readUInt32BE(HOOK_VERSION_OFFSET), 0, "version");
    assert.equal(hook.readUInt32BE(HOOK_PAYLOAD_LEN_OFFSET), 24, "payload length");
    assert.equal(dex, PERPS_DEX, "perps");
    assert.deepEqual(decodeHyperCoreHook(hook), { recipient, dex });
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
  assert.equal(maxFeeFor(1_000_000n, 1.234, 0n), 149n, "sub-centi-bp rounds up: 1.24 bp of 1e6 = 124, * 1.2");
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

test("encodeHyperCoreHook: mixed case, spot dex, and only the two documented dex values", () => {
  assert.deepEqual(encodeHyperCoreHook(ADDR.toUpperCase().replace("0X", "0x")), encodeHyperCoreHook(ADDR));
  assert.equal(encodeHyperCoreHook(ADDR, SPOT_DEX).subarray(HOOK_DEX_OFFSET).toString("hex"), "ffffffff");
  for (const bad of [-1, 1, 2 ** 32, 0.5]) assert.throws(() => encodeHyperCoreHook(ADDR, bad), /dex must be/);
});

test("decodeHyperCoreHook round-trips and rejects non-HyperCore hooks", () => {
  const h = encodeHyperCoreHook(ADDR, SPOT_DEX);
  assert.deepEqual(decodeHyperCoreHook(h), { recipient: ADDR, dex: SPOT_DEX });
  assert.equal(decodeHyperCoreHook(h.subarray(0, 55)), null, "short");
  for (const at of [0, HOOK_VERSION_OFFSET + 3, HOOK_PAYLOAD_LEN_OFFSET + 3]) {
    const bad = Buffer.from(h);
    bad[at] ^= 1;
    assert.equal(decodeHyperCoreHook(bad), null, `byte ${at}`);
  }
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
  const guard = /if\s*\(\s*!SEND\s*\)\s*\{[^}]*?process\.exit\(\s*0\s*\)/.exec(src);
  assert.ok(guard, "dry-run exit present");
  const exitEnd = guard.index + guard[0].length;
  assert.equal(src.match(/sendRawTransaction/g)?.length, 1);
  assert.ok(src.indexOf("sendRawTransaction") > exitEnd, "send only after the dry-run exit");
});
