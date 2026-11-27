// Sweep relay: our receive_message builder through Circle's real mainnet MessageTransmitterV2 and
// TokenMessengerMinterV2 in LiteSVM. The one change to mainnet state is the attester set, swapped for one test key
// so we can sign a HyperEVM -> Solana burn ourselves; parsing, nonce, token pair and mint are Circle's code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount, sign } from "viem/accounts";
import { FAST_FINALITY, HYPEREVM_DOMAIN, SOLANA_DOMAIN } from "../../sdk/src/cctp.js";
import { coinFeed, reservePda, vaultAta } from "../../sdk/src/program.js";
import {
  buildReceiveMessage,
  decodeMessage,
  feeRecipientFrom,
  solanaAtaHook,
  usedNoncePda,
} from "../../sdk/src/sweep.js";
import { FIXTURES, TMM_V2, USDC_MINT, createSvm } from "../helpers/svm.js";

const USDC = USDC_MINT.mainnet;
const fixture = (name: string) => {
  const f = JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES.mainnet), "utf8"));
  return { pubkey: new PublicKey(f.pubkey), data: Buffer.from(f.data, "base64") };
};
const mtState = fixture("message_transmitter");
const tokenMessenger = fixture("token_messenger").data;
const feeRecipient = feeRecipientFrom(tokenMessenger);
// Field offsets in Circle's v2 accounts (programs/v2 state.rs): disc 8, then the fields named here.
const MT_ATTESTERS = 8 + 32 * 4 + 1 + 4 + 4; // owner, pending_owner, attester_manager, pauser | paused | local_domain | version
const MT_VERSION = 8 + 32 * 4 + 1 + 4;
const TM_BODY_VERSION = 8 + 32 * 3; // denylister, owner, pending_owner
const RTM_TOKEN_MESSENGER = 8 + 4; // domain u32
const TOKEN_PAIR_REMOTE_TOKEN = 8 + 4; // remote_domain u32
const STANDARD_FINALITY = 2000;
const NO_CU_IX = 0; // a legacy receive tx has no room for a compute-budget ix (the real relay uses a v0 tx + LUT)

/** Rewrites the attester set to [attester] with threshold 1: threshold u32 | count u32 | 32-byte attesters. */
function withTestAttester(data: Buffer, attester: Buffer): Buffer {
  const n = data.readUInt32LE(MT_ATTESTERS + 4);
  const u32 = (v: number) => Buffer.from([v, 0, 0, 0]);
  return Buffer.concat([
    data.subarray(0, MT_ATTESTERS),
    u32(1),
    u32(1),
    attester,
    data.subarray(MT_ATTESTERS + 8 + 32 * n),
  ]);
}

function setup() {
  const h = createSvm({ programSo: null }); // talos is only needed for its PDA math here
  const attesterKey = generatePrivateKey();
  const attester = Buffer.concat([
    Buffer.alloc(12),
    Buffer.from(privateKeyToAccount(attesterKey).address.slice(2), "hex"),
  ]);
  const acct = h.svm.getAccount(mtState.pubkey);
  assert.ok(acct);
  h.svm.setAccount(mtState.pubkey, { ...acct, data: withTestAttester(mtState.data, attester) });
  const relayer = Keypair.generate();
  h.fundSol(relayer.publicKey);
  const trader = Keypair.generate();
  const traderUsdc = getAssociatedTokenAddressSync(USDC, trader.publicKey);
  h.setTokenAccount(traderUsdc, trader.publicKey, 0n);
  h.setTokenAccount(getAssociatedTokenAddressSync(USDC, feeRecipient, true), feeRecipient, 0n);
  const attest = async (message: Buffer, key = attesterKey) =>
    Buffer.from(await sign({ hash: keccak256(message), privateKey: key, to: "bytes" }));
  const receive = async (message: Buffer, key?: `0x${string}`) =>
    h.send(
      [
        buildReceiveMessage({
          payer: relayer.publicKey,
          message,
          attestation: await attest(message, key),
          feeRecipient,
        }),
      ],
      [relayer],
      NO_CU_IX,
    );
  return { h, relayer, trader, traderUsdc, receive };
}

const u32be = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u256 = (n: bigint) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");

/** A HyperEVM -> Solana burn message, laid out as MessageV2 + BurnMessageV2 (see sdk/src/sweep.ts). */
function burnMessage(o: {
  recipient: PublicKey;
  owner: PublicKey;
  amount: bigint;
  fee?: bigint;
  finality?: number;
  destDomain?: number;
}) {
  const fee = u256(o.fee ?? 0n);
  const body = Buffer.concat([
    u32be(tokenMessenger.readUInt32LE(TM_BODY_VERSION)),
    fixture("token_pair_19_usdc").data.subarray(TOKEN_PAIR_REMOTE_TOKEN, TOKEN_PAIR_REMOTE_TOKEN + 32),
    o.recipient.toBuffer(),
    u256(o.amount),
    Buffer.alloc(32, 7), // messageSender
    fee, // maxFee
    fee, // feeExecuted
    u256(0n), // expirationBlock
    Buffer.from(solanaAtaHook(o.owner).slice(2), "hex"),
  ]);
  return Buffer.concat([
    u32be(mtState.data.readUInt32LE(MT_VERSION)),
    u32be(HYPEREVM_DOMAIN),
    u32be(o.destDomain ?? SOLANA_DOMAIN),
    randomBytes(32), // nonce
    fixture("remote_token_messenger_19").data.subarray(RTM_TOKEN_MESSENGER, RTM_TOKEN_MESSENGER + 32),
    TMM_V2.toBuffer(),
    Buffer.alloc(32), // destinationCaller: anyone
    u32be(FAST_FINALITY), // minFinalityThreshold
    u32be(o.finality ?? STANDARD_FINALITY), // finalityThresholdExecuted
    body,
  ]);
}

test("a 25 USDC receive mints to the trader and creates the used-nonce PDA", async () => {
  const { h, trader, traderUsdc, receive } = setup();
  const m = burnMessage({ recipient: traderUsdc, owner: trader.publicKey, amount: 25_000_000n });
  const d = decodeMessage(m);
  assert.equal(d.sourceDomain, HYPEREVM_DOMAIN);
  assert.ok(d.mintRecipient.equals(traderUsdc));
  const r = await receive(m);
  assert.ok(r.ok, r.logs.slice(-6).join("\n"));
  assert.equal(h.tokenBalance(traderUsdc), 25_000_000n);
  assert.ok(h.svm.getAccount(usedNoncePda(m)), "used-nonce PDA");

  const replay = await receive(m);
  assert.equal(replay.ok, false, "replay refused");
  const nonce = usedNoncePda(m).toBase58();
  assert.ok(
    replay.logs.some((l) => l.includes(nonce) && l.includes("already in use")),
    "used nonce",
  );
  assert.equal(h.tokenBalance(traderUsdc), 25_000_000n);
});

test("a message signed by a non-attester is refused and mints nothing", async () => {
  const { h, trader, traderUsdc, receive } = setup();
  const m = burnMessage({ recipient: traderUsdc, owner: trader.publicKey, amount: 1_000_000n });
  const r = await receive(m, generatePrivateKey());
  assert.equal(r.ok, false);
  assert.ok(
    r.logs.some((l) => l.includes("InvalidAttesterSignature")),
    r.logs.slice(-6).join("\n"),
  );
  assert.equal(h.tokenBalance(traderUsdc), 0n);
  assert.equal(h.svm.getAccount(usedNoncePda(m)), null);
});

test("a fast (unfinalized) sweep refills a Talos reserve vault, minus the fee", async () => {
  const { h, trader, receive } = setup();
  const reserve = reservePda(trader.publicKey, "0xae4cd77925ea732fc79b89597f577a7dbb6bcd7a", coinFeed("SOL"));
  const vault = vaultAta(reserve, USDC);
  h.setTokenAccount(vault, reserve, 0n);
  const m = burnMessage({
    recipient: vault,
    owner: reserve,
    amount: 10_000_000n,
    fee: 50_000n,
    finality: FAST_FINALITY,
  });
  const r = await receive(m);
  assert.ok(r.ok, r.logs.slice(-6).join("\n"));
  assert.equal(h.tokenBalance(vault), 9_950_000n);
});

test("the builder refuses a message for another domain before anything is sent", () => {
  const { relayer, trader, traderUsdc } = setup();
  const message = burnMessage({ recipient: traderUsdc, owner: trader.publicKey, amount: 1n, destDomain: 6 });
  assert.throws(
    () => buildReceiveMessage({ payer: relayer.publicKey, message, attestation: Buffer.alloc(65), feeRecipient }),
    /domain 6/,
  );
});
