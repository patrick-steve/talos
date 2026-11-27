// The mainnet build (talos.so) has no sandbox: sandbox_set_price always fails SandboxOnly, and a program-owned
// MockPrice is never accepted as a rescue price. docs/sandbox.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DISC,
  ERR,
  PROGRAM_ID,
  SIDE_LONG,
  depositIx,
  initReserveIx,
  mockPricePda,
  rescueIx,
  reservePda,
  sandboxSetPriceIx,
} from "../../sdk/src/program.js";
import { USDC_MINT, createSvm, expectErrorCode, type SendResult } from "../helpers/svm.js";

const HL = "0xae4cd77925ea732fc79b89597f577a7dbb6bcd7a";
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const USDC = (x: number) => BigInt(Math.round(x * 1e6));
const E8 = (x: number) => BigInt(Math.round(x * 1e8));

function ok(r: SendResult) {
  assert.ok(r.ok, `${r.err}\n${r.logs.slice(-8).join("\n")}`);
}

test("mainnet build: sandbox_set_price fails SandboxOnly and a MockPrice can't trigger a rescue", () => {
  const h = createSvm();
  const [owner, keeper] = [Keypair.generate(), Keypair.generate()];
  for (const k of [owner, keeper]) h.fundSol(k.publicKey);
  const ownerUsdc = getAssociatedTokenAddressSync(USDC_MINT.mainnet, owner.publicKey);
  h.setTokenAccount(ownerUsdc, owner.publicKey, USDC(90));
  const params = {
    keeper: keeper.publicKey,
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
    shrinkOptIn: false,
  };
  const reserve = reservePda(owner.publicKey, HL, Buffer.from(SOL_FEED, "hex"));
  ok(h.send([initReserveIx({ owner: owner.publicKey, hlRecipient: HL, params })], [owner]));
  ok(h.send([depositIx({ owner: owner.publicKey, reserve, ownerToken: ownerUsdc, amount: USDC(90) })], [owner]));

  // Also proves this is the mainnet binary: the sandbox build would accept it.
  for (const signer of [owner, keeper])
    expectErrorCode(
      h.send([sandboxSetPriceIx({ signer: signer.publicKey, reserve, priceE8: E8(65) })], [signer]),
      ERR.SandboxOnly,
    );

  // A valid, fresh, program-owned MockPrice for this reserve, below the alarm, at its real PDA.
  // MockPrice layout (state.rs, docs/program.md): disc[8] | reserve[32] | price_e8 u64 | publish_time i64.
  const fake = mockPricePda(reserve);
  const d = Buffer.alloc(56);
  Buffer.from(DISC.mockPriceAccount).copy(d, 0);
  reserve.toBuffer().copy(d, 8);
  d.writeBigUInt64LE(E8(65), 40);
  d.writeBigInt64LE(h.now(), 48);
  h.svm.setAccount(fake, {
    lamports: 2_000_000 /* > rent for 56 bytes */,
    data: d,
    owner: PROGRAM_ID,
    executable: false,
    rentEpoch: 0,
  });
  const ev = Keypair.generate();
  const ix = rescueIx({
    keeper: keeper.publicKey,
    reserve,
    priceUpdate: fake,
    messageSentEventData: ev.publicKey,
    amount: USDC(10),
    maxFee: USDC(0.3),
  });
  expectErrorCode(h.send([ix], [keeper, ev]), ERR.InvalidPriceAccount);
});
