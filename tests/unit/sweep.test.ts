// Sweep encoding: pinned against real mainnet HyperEVM -> Solana receives captured by `npm run verify:receive`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { HYPEREVM_DOMAIN, SOLANA_DOMAIN, TOKEN_MESSENGER_MINTER_V2, USDC_MINT_MAINNET } from "../../sdk/src/cctp.js";
import {
  buildReceiveMessage,
  decodeMessage,
  feeRecipientFrom,
  MSG,
  SWEEP_HOOK_LEN,
  solanaAtaHook,
  sweepActionParams,
  TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET,
  usedNoncePda,
} from "../../sdk/src/sweep.js";

interface Receive {
  signature: string;
  data: string;
  accounts: string[];
}
const receives = JSON.parse(
  readFileSync(new URL("../fixtures/cctp/mainnet-receives.json", import.meta.url), "utf8"),
) as Receive[];
const tokenMessenger = JSON.parse(
  readFileSync(new URL("../fixtures/mainnet/token_messenger.json", import.meta.url), "utf8"),
) as { data: string };
const feeRecipient = feeRecipientFrom(Buffer.from(tokenMessenger.data, "base64"));

// receive_message data: disc 8 | message length u32 LE | message | attestation length u32 LE | attestation.
const MESSAGE_OFFSET = 12;
function split(data: Buffer) {
  const mlen = data.readUInt32LE(8);
  const message = data.subarray(MESSAGE_OFFSET, MESSAGE_OFFSET + mlen);
  return { message, attestation: data.subarray(MESSAGE_OFFSET + mlen + 4) };
}
// Account indexes in receive_message (see buildReceiveMessage).
const CALLER = 1;
const USED_NONCE = 4;
const FEE_RECIPIENT_ATA = 14;
const MINT_RECIPIENT = 15;
const RECEIVE_ACCOUNTS = 20;

// The hook of mainnet receive 4QAgre…: HyperCore's 60-byte prefix + the 57 bytes the trader signed in `data`.
const REAL_HOOK =
  "636374702d666f727761726400000000000000000000000000000000000000557c8529c4b2570768fd7662e394935a5b97ab0615000001a217579dfd" +
  "636374702d666f727761726400000000000000000000000001cdab60b56941629bb7e935d445a935378667b1f3bfa14d8c1594a889a9200ce5";
const HYPERCORE_PREFIX_LEN = 60;
const OWNER = new PublicKey(Buffer.from(REAL_HOOK.slice(-64), "hex"));

test("fixture holds the pinned withdrawal and several distinct real receives", () => {
  assert.ok(receives.length >= 5);
  assert.ok(receives.some((r) => r.signature.startsWith("4QAgre")));
  assert.equal(new Set(receives.map((r) => r.accounts[MINT_RECIPIENT])).size >= 2, true, "recipients");
});

test("our createATA hook is the user part of the real 117-byte withdrawal hook", () => {
  const real = receives.find((r) => r.signature.startsWith("4QAgre"));
  assert.ok(real);
  const hook = decodeMessage(split(Buffer.from(real.data, "hex")).message).hook;
  assert.equal(hook.toString("hex"), REAL_HOOK);
  assert.equal(hook.length, HYPERCORE_PREFIX_LEN + SWEEP_HOOK_LEN);
  assert.equal(solanaAtaHook(OWNER).slice(2), REAL_HOOK.slice(HYPERCORE_PREFIX_LEN * 2));
});

test("sweep destination is the owner's USDC ATA, the real mint recipient", () => {
  const p = sweepActionParams({ owner: OWNER, amountUsdc: 1 });
  assert.equal(p.destinationRecipient, "AmRo9H7NL8gZpJQB8WdQAvJ5UBLJzQcPBHz7VKrC9rJz");
  assert.equal(p.destinationChainId, SOLANA_DOMAIN);
  assert.equal(p.addressEncoding, "base58");
  assert.equal(p.sourceDex, "");
  assert.equal(p.data, solanaAtaHook(OWNER));
  assert.equal(sweepActionParams({ owner: OWNER, amountUsdc: 1, fromSpot: true }).sourceDex, "spot");
});

for (const r of receives) {
  const data = Buffer.from(r.data, "hex");
  const { message, attestation } = split(data);
  const real = r.accounts.map((a) => new PublicKey(a));

  test(`decodeMessage reads ${r.signature.slice(0, 8)}… at the tabled offsets`, () => {
    const m = decodeMessage(message);
    assert.equal(m.sourceDomain, HYPEREVM_DOMAIN);
    assert.equal(m.destDomain, SOLANA_DOMAIN);
    assert.ok(m.recipientProgram.equals(TOKEN_MESSENGER_MINTER_V2));
    assert.ok(m.mintRecipient.equals(real[MINT_RECIPIENT]));
    assert.ok(m.nonce.equals(message.subarray(MSG.nonce, MSG.nonce + 32)));
    assert.ok(m.amount > m.feeExecuted && m.feeExecuted >= 0n);
    assert.ok(usedNoncePda(message).equals(real[USED_NONCE]), "used-nonce PDA");
  });

  test(`buildReceiveMessage rebuilds ${r.signature.slice(0, 8)}… byte for byte`, () => {
    assert.ok(getAssociatedTokenAddressSync(USDC_MINT_MAINNET, feeRecipient, true).equals(real[FEE_RECIPIENT_ATA]));
    const ix = buildReceiveMessage({ payer: real[0], message, attestation, feeRecipient });
    assert.ok(ix.data.equals(data), "data");
    assert.equal(real.length, RECEIVE_ACCOUNTS);
    assert.equal(ix.keys.length, RECEIVE_ACCOUNTS);
    ix.keys.forEach((k, i) => i === CALLER || assert.ok(k.pubkey.equals(real[i]), `account #${i}`));
  });
}

test("the builder refuses a message not for TokenMessengerMinterV2 or not to Solana", () => {
  const { message, attestation } = split(Buffer.from(receives[0].data, "hex"));
  const build = (m: Buffer) => buildReceiveMessage({ payer: OWNER, message: m, attestation, feeRecipient });
  const otherRecipient = Buffer.from(message);
  otherRecipient[MSG.recipient] ^= 1;
  assert.throws(() => build(otherRecipient), /not for TokenMessengerMinterV2/);
  const toDomain6 = Buffer.from(message);
  toDomain6.writeUInt32BE(6, MSG.destDomain);
  assert.throws(() => build(toDomain6), /domain 6/);
});

test("feeRecipientFrom reads TokenMessenger.fee_recipient at offset 109", () => {
  const key = new PublicKey(Buffer.alloc(32, 9));
  const tm = Buffer.alloc(TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET + 64);
  key.toBuffer().copy(tm, 109);
  assert.equal(TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET, 109);
  assert.ok(feeRecipientFrom(tm).equals(key));
});

test("the sweep script reaches the withdrawal and the Solana send only past a --send gate", () => {
  const src = readFileSync(new URL("../../scripts/src/sweep.ts", import.meta.url), "utf8");
  const all = (s: string) => [...src.matchAll(new RegExp(s.replace(/[(.)]/g, "\\$&"), "g"))].map((m) => m.index);
  const GATE = 'if (!has("send"))';
  // Each guarded call follows a --send gate in its own branch, and that gate exits before it.
  const gated = (i: number) => {
    const gate = src.lastIndexOf(GATE, i);
    const branch = Math.max(src.lastIndexOf('if (has("relay"))', i), src.lastIndexOf("} else {", i));
    return gate > branch && src.indexOf("process.exit(0)", gate) < i;
  };
  assert.deepEqual(all("sendToEvmWithData(").length, 1);
  assert.ok(gated(all("sendToEvmWithData(")[0]), "sendToEvmWithData");
  const sends = all("sendTransaction(");
  assert.equal(sends.length, 1);
  const sendV0 = src.indexOf("async function sendV0(");
  assert.ok(sendV0 >= 0 && sends[0] > sendV0 && sends[0] < src.indexOf("\n}\n", sendV0), "inside sendV0");
  const relays = all("await relay(");
  assert.equal(relays.length, 2);
  for (const i of relays) assert.ok(gated(i), `relay at ${i}`);
});
