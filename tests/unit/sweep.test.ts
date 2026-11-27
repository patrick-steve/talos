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
  hookAtaOwner,
  MSG,
  RECEIVE_MESSAGE_DISC,
  splitReceiveData,
  SWEEP_HOOK_LEN,
  solanaAtaHook,
  sweepActionParams,
  TOKEN_MESSENGER_FEE_RECIPIENT_OFFSET,
  usedNoncePda,
} from "../../sdk/src/sweep.js";
import * as browser from "../../sdk/src/sweep-action.js";
import { USDC_MINT_DEVNET } from "../../sdk/src/program.js";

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

// Known values of each pinned receive (read off the mainnet transactions), so a wrong offset cannot pass.
const KNOWN: Record<string, { amount: bigint; fee: bigint; nonce: string; hook: number }> = {
  "4QAgreZU": {
    amount: 194_305_677n,
    fee: 500_000n,
    nonce: "bb6a717452cf67f5baa535a9ecff9eab40294a11a21db7bf1173a87da98ad5e7",
    hook: 117,
  },
  "4t9VeVtv": {
    amount: 19_085_921n,
    fee: 500_000n,
    nonce: "9f3d634cb6deb0242f4ffca5ebc85f4c758e382187b64d1cdfd48791239f0327",
    hook: 117,
  },
  GffU6KsM: {
    amount: 11_152_710_000n,
    fee: 0n,
    nonce: "6fc1cbc2fa4858f26547420d7397d639c7f881f4b64b2521dacf4a79b5307731",
    hook: 0,
  },
  "2WT7wCM2": {
    amount: 11_242_350_000n,
    fee: 0n,
    nonce: "e42b9b9caf99cd070e22a1955c027ac1bd41c5a37b1f9cd938e4b993f85397f7",
    hook: 0,
  },
  "3CXAsxaP": {
    amount: 127_257_961n,
    fee: 500_000n,
    nonce: "58a5cc4ca0f6265dba7e911ea9317e1aa6f0d8c96fe56b8521139090064f2911",
    hook: 117,
  },
};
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
  const hook = decodeMessage(splitReceiveData(Buffer.from(real.data, "hex")).message).hook;
  assert.equal(hook.toString("hex"), REAL_HOOK);
  assert.equal(hook.length, HYPERCORE_PREFIX_LEN + SWEEP_HOOK_LEN);
  assert.equal(solanaAtaHook(OWNER).slice(2), REAL_HOOK.slice(HYPERCORE_PREFIX_LEN * 2));
  assert.ok(hookAtaOwner(hook)?.equals(OWNER), "relay reads the ATA owner from the hook");
});

test("the relay finds no ATA owner in a message without the createATA hook", () => {
  const plain = receives.find((r) => r.signature.startsWith("GffU6KsM"));
  assert.ok(plain);
  assert.equal(hookAtaOwner(decodeMessage(splitReceiveData(Buffer.from(plain.data, "hex")).message).hook), null);
  assert.equal(hookAtaOwner(Buffer.alloc(117)), null);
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

// F-37: the web app builds the action from sdk/src/sweep-action.ts, which must stay free of node:crypto.
test("the browser-safe sweep-action module is what sweep.ts exports, with the whole action pinned", () => {
  assert.equal(sweepActionParams, browser.sweepActionParams);
  assert.equal(solanaAtaHook, browser.solanaAtaHook);
  assert.equal(SWEEP_HOOK_LEN, browser.SWEEP_HOOK_LEN);
  const { recipientTokenAccount, ...action } = browser.sweepActionParams({
    owner: OWNER,
    amountUsdc: "25.5",
    mint: USDC_MINT_DEVNET,
  });
  assert.deepEqual(action, {
    token: "USDC",
    amount: "25.5",
    sourceDex: "",
    destinationRecipient: "BqHsZJKeTEXw5PYQxt8uWb33483VwrRaSH1TxKhoEgp2",
    addressEncoding: "base58",
    destinationChainId: 5,
    gasLimit: 200_000,
    data: `0x${REAL_HOOK.slice(HYPERCORE_PREFIX_LEN * 2)}`,
  });
  assert.equal(recipientTokenAccount.toBase58(), action.destinationRecipient);
  const src = readFileSync(new URL("../../sdk/src/sweep-action.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "node:/);
});

for (const r of receives) {
  const data = Buffer.from(r.data, "hex");
  const { message, attestation } = splitReceiveData(data);
  const real = r.accounts.map((a) => new PublicKey(a));

  test(`decodeMessage reads ${r.signature.slice(0, 8)}… at the tabled offsets`, () => {
    const m = decodeMessage(message);
    assert.equal(m.sourceDomain, HYPEREVM_DOMAIN);
    assert.equal(m.destDomain, SOLANA_DOMAIN);
    assert.ok(m.recipientProgram.equals(TOKEN_MESSENGER_MINTER_V2));
    assert.ok(m.mintRecipient.equals(real[MINT_RECIPIENT]));
    const known = KNOWN[r.signature.slice(0, 8)];
    assert.ok(known, "known values pinned");
    assert.equal(m.nonce.toString("hex"), known.nonce);
    assert.equal(m.amount, known.amount);
    assert.equal(m.feeExecuted, known.fee);
    assert.equal(m.hook.length, known.hook);
    assert.ok(usedNoncePda(message).equals(real[USED_NONCE]), "used-nonce PDA");
  });

  // The message and attestation come from this same data, so the data check pins the discriminator and framing;
  // the 20 accounts are the independent evidence.
  test(`buildReceiveMessage rebuilds ${r.signature.slice(0, 8)}…: framing and all accounts`, () => {
    assert.ok(getAssociatedTokenAddressSync(USDC_MINT_MAINNET, feeRecipient, true).equals(real[FEE_RECIPIENT_ATA]));
    assert.ok(data.subarray(0, 8).equals(RECEIVE_MESSAGE_DISC), "real discriminator");
    const ix = buildReceiveMessage({ payer: real[0], message, attestation, feeRecipient });
    assert.ok(ix.data.equals(data), "data");
    assert.equal(real.length, RECEIVE_ACCOUNTS);
    assert.equal(ix.keys.length, RECEIVE_ACCOUNTS);
    ix.keys.forEach((k, i) => i === CALLER || assert.ok(k.pubkey.equals(real[i]), `account #${i}`));
  });
}

test("the builder refuses a message not for TokenMessengerMinterV2 or not to Solana", () => {
  const { message, attestation } = splitReceiveData(Buffer.from(receives[0].data, "hex"));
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
