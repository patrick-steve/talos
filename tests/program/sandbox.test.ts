// The judge sandbox build (talos_sandbox.so) against Circle's DEVNET CCTP programs and state: a mock price set by
// the keeper triggers the same rescue a "crash" press does on devnet (devnet USDC -> testnet forwarder -> HyperCore
// testnet), and every rescue limit still applies. docs/sandbox.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  CCTP_FORWARDER_MAINNET,
  CCTP_FORWARDER_TESTNET,
  encodeHyperCoreHook,
  evmToPubkey,
} from "../../sdk/src/cctp.js";
import {
  ERR,
  SIDE_LONG,
  depositIx,
  initReserveIx,
  mockPricePda,
  rescueIx,
  reservePda,
  sandboxSetPriceIx,
  vaultAta,
  type ReserveParams,
} from "../../sdk/src/program.js";
import { TALOS_SANDBOX_SO, TALOS_SO, USDC_MINT, createSvm, expectErrorCode, type SendResult } from "../helpers/svm.js";

const HL = "0xae4cd77925ea732fc79b89597f577a7dbb6bcd7a";
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const MINT = USDC_MINT.devnet;
const USDC = (x: number) => BigInt(Math.round(x * 1e6));
const E8 = (x: number) => BigInt(Math.round(x * 1e8));

/** The prototype's sandbox reserve on devnet USDC: long SOL, alarm 70, 50 per rescue, 80 per hour; 100 USDC in. */
function setup() {
  const h = createSvm({ network: "devnet", programSo: TALOS_SANDBOX_SO });
  const [owner, keeper, stranger] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  for (const k of [owner, keeper, stranger]) h.fundSol(k.publicKey);
  const ownerUsdc = getAssociatedTokenAddressSync(MINT, owner.publicKey);
  h.setTokenAccount(ownerUsdc, owner.publicKey, USDC(500));
  const params = (k: PublicKey = keeper.publicKey): ReserveParams => ({
    keeper: k,
    pythFeedId: Buffer.from(SOL_FEED, "hex"),
    side: SIDE_LONG,
    alarmPriceE8: E8(70),
    priceToleranceBps: 50,
    maxPriceAgeSecs: 60,
    maxPerRescue: USDC(50),
    maxPerHour: USDC(80),
    cooldownSecs: 30,
    maxFeeCap: USDC(0.5),
    keeperAlarmMoveBps: 1000,
    shrinkOptIn: true,
  });
  const reserve = reservePda(owner.publicKey, HL, Buffer.from(SOL_FEED, "hex"));
  ok(h.send([initReserveIx({ owner: owner.publicKey, hlRecipient: HL, params: params(), mint: MINT })], [owner]));
  ok(
    h.send(
      [depositIx({ owner: owner.publicKey, reserve, ownerToken: ownerUsdc, amount: USDC(100), mint: MINT })],
      [owner],
    ),
  );
  const setPrice = (signer: Keypair, price: number, r = reserve) =>
    h.send([sandboxSetPriceIx({ signer: signer.publicKey, reserve: r, priceE8: E8(price) })], [signer]);
  const rescue = (amount: bigint, priceUpdate = mockPricePda(reserve)) => {
    const ev = Keypair.generate();
    const ix = rescueIx({
      keeper: keeper.publicKey,
      reserve,
      priceUpdate,
      messageSentEventData: ev.publicKey,
      amount,
      maxFee: USDC(0.3),
      mint: MINT,
    });
    return { ev, res: h.send([ix], [keeper, ev]) };
  };
  return { h, owner, keeper, stranger, params, reserve, setPrice, rescue };
}

function ok(r: SendResult) {
  assert.ok(r.ok, `${r.err}\n${r.logs.slice(-8).join("\n")}`);
  return r;
}

const sha256 = (u: URL) => createHash("sha256").update(readFileSync(u)).digest("hex");

test("the loaded binary is the sandbox build, not the mainnet talos.so", () => {
  assert.notEqual(sha256(TALOS_SANDBOX_SO), sha256(TALOS_SO), "talos_sandbox.so must differ from talos.so");
  const src = new URL("../../programs/talos/src/", import.meta.url);
  const newestSrc = Math.max(...readdirSync(src).map((f) => statSync(new URL(f, src)).mtimeMs));
  assert.ok(statSync(TALOS_SANDBOX_SO).mtimeMs >= newestSrc, "talos_sandbox.so is stale: run npm run build:sandbox");
  const s = setup();
  ok(s.setPrice(s.keeper, 80)); // the mainnet build fails this with SandboxOnly
});

test("crash then rescue: real devnet CCTP burn to the testnet forwarder, with every limit still applied", () => {
  const s = setup();
  const mock = mockPricePda(s.reserve);

  expectErrorCode(s.setPrice(s.stranger, 1), ERR.NotOwnerOrKeeper);
  ok(s.setPrice(s.keeper, 80));
  expectErrorCode(s.rescue(USDC(20)).res, ERR.AlarmNotCrossed);

  ok(s.setPrice(s.keeper, 65)); // the crash button
  const { ev, res } = s.rescue(USDC(20));
  ok(res);
  assert.equal(s.h.tokenBalance(vaultAta(s.reserve, MINT)), USDC(80));
  const data = Buffer.from(s.h.svm.getAccount(ev.publicKey)?.data ?? []);
  assert.ok(data.includes(evmToPubkey(CCTP_FORWARDER_TESTNET).toBuffer()), "burn goes to the testnet forwarder");
  assert.ok(!data.includes(evmToPubkey(CCTP_FORWARDER_MAINNET).toBuffer()), "not the mainnet forwarder");
  assert.ok(data.includes(encodeHyperCoreHook(HL)), "hook carries the owner's HyperCore address");

  s.h.advance(5);
  ok(s.setPrice(s.keeper, 64)); // overwrites the same PDA
  assert.equal(s.h.svm.getAccount(mock)!.data.length, 56); // 8 disc + 32 reserve + 8 price_e8 + 8 publish_time
  expectErrorCode(s.rescue(USDC(10)).res, ERR.Cooldown);
  s.h.advance(61);
  expectErrorCode(s.rescue(USDC(10)).res, ERR.StalePrice);
});

test("another reserve's mock price can't trigger this reserve", () => {
  const s = setup();
  const other = Keypair.generate();
  s.h.fundSol(other.publicKey, 1);
  const otherReserve = reservePda(other.publicKey, HL, Buffer.from(SOL_FEED, "hex"));
  ok(
    s.h.send(
      [initReserveIx({ owner: other.publicKey, hlRecipient: HL, params: s.params(other.publicKey), mint: MINT })],
      [other],
    ),
  );
  ok(s.setPrice(other, 1, otherReserve));
  expectErrorCode(s.rescue(USDC(10), mockPricePda(otherReserve)).res, ERR.InvalidPriceAccount);
});

test("the owner can set the price too, but never to zero", () => {
  const s = setup();
  expectErrorCode(s.setPrice(s.owner, 0), ERR.InvalidPrice);
  ok(s.setPrice(s.owner, 65));
  ok(s.rescue(USDC(20)).res);
});
