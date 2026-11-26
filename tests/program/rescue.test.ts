// rescue in LiteSVM: every guard, and a real burn through Circle's mainnet CCTP V2 programs to the HyperCore forwarder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  CCTP_FORWARDER_MAINNET,
  MESSAGE_TRANSMITTER_V2,
  encodeHyperCoreHook,
  evmToPubkey,
} from "../../sdk/src/cctp.js";
import {
  ERR,
  PROGRAM_ID,
  SIDE_LONG,
  decodeReserve,
  depositIx,
  initReserveIx,
  parseRescueSent,
  rescueIx,
  reservePda,
  setPausedIx,
  updateParamsIx,
  vaultAta,
  type ReserveParams,
} from "../../sdk/src/program.js";
import { USDC_MINT, createSvm, expectErrorCode, type Harness, type SendResult } from "../helpers/svm.js";

const HL = "0xae4cd77925ea732fc79b89597f577a7dbb6bcd7a";
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const BTC_FEED = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
/** Pyth Solana receiver, owner of every PriceUpdateV2: https://docs.pyth.network/price-feeds/contract-addresses/solana */
const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/** sha256("account:PriceUpdateV2")[..8], as in programs/talos/src/pyth.rs. */
const PRICE_UPDATE_V2_DISC = [34, 241, 35, 99, 157, 126, 244, 205];
const USDC = (x: number) => BigInt(Math.round(x * 1e6));
const E8 = (x: number) => BigInt(Math.round(x * 1e8));

/** Writes a Pyth PriceUpdateV2 (layout in programs/talos/src/pyth.rs) with exponent -8. */
function setPrice(
  h: Harness,
  addr: PublicKey,
  o: { price: number; publishTime?: bigint; feed?: string; full?: boolean; owner?: PublicKey; disc?: number[] },
) {
  const full = o.full ?? true;
  const t = o.publishTime ?? h.now();
  const d = Buffer.alloc(8 + 32 + (full ? 1 : 2) + 84 + 8);
  let p = 0;
  Buffer.from(o.disc ?? PRICE_UPDATE_V2_DISC).copy(d, p);
  p += 8 + 32; // write authority
  d.set(full ? [1] : [0, 3], p); // Full, or Partial { num_signatures: 3 }
  p += full ? 1 : 2;
  Buffer.from(o.feed ?? SOL_FEED, "hex").copy(d, p);
  p += 32;
  p = d.writeBigInt64LE(E8(o.price), p);
  p = d.writeBigUInt64LE(1_000_000n, p); // conf
  p = d.writeInt32LE(-8, p);
  p = d.writeBigInt64LE(t, p);
  p = d.writeBigInt64LE(t - 1n, p); // prev_publish_time
  p = d.writeBigInt64LE(E8(o.price), p); // ema_price
  d.writeBigUInt64LE(1_000_000n, p); // ema_conf; posted_slot stays 0
  h.svm.setAccount(addr, {
    lamports: 2_000_000,
    data: d,
    owner: o.owner ?? PYTH_RECEIVER,
    executable: false,
    rentEpoch: 0,
  });
}

/** The prototype's reserve: long SOL, alarm 70, 50 per rescue, 80 per hour, 0.5 fee cap; 90 USDC in, price 69.9. */
function setup() {
  const h = createSvm();
  const [owner, keeper, stranger] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  for (const k of [owner, keeper, stranger]) h.fundSol(k.publicKey);
  const ownerUsdc = getAssociatedTokenAddressSync(USDC_MINT.mainnet, owner.publicKey);
  h.setTokenAccount(ownerUsdc, owner.publicKey, USDC(90));
  const params = (over: Partial<ReserveParams> = {}): ReserveParams => ({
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
    ...over,
  });
  const reserve = reservePda(owner.publicKey, HL);
  const vault = vaultAta(reserve);
  ok(h.send([initReserveIx({ owner: owner.publicKey, hlRecipient: HL, params: params() })], [owner]));
  ok(h.send([depositIx({ owner: owner.publicKey, reserve, ownerToken: ownerUsdc, amount: USDC(90) })], [owner]));
  const price = Keypair.generate().publicKey;
  setPrice(h, price, { price: 69.9 });
  const rescue = (amount: bigint, maxFee = USDC(0.3), signer = keeper, priceUpdate = price) => {
    const ev = Keypair.generate();
    const ix = rescueIx({
      keeper: signer.publicKey,
      reserve,
      priceUpdate,
      messageSentEventData: ev.publicKey,
      amount,
      maxFee,
    });
    return { ix, ev, send: () => h.send([ix], [signer, ev]) };
  };
  const state = () => decodeReserve(Buffer.from(h.svm.getAccount(reserve)!.data));
  return { h, owner, keeper, stranger, params, reserve, vault, price, rescue, state };
}

function ok(r: SendResult) {
  assert.ok(r.ok, `${r.err}\n${r.logs.slice(-8).join("\n")}`);
  return r;
}

test("a valid rescue burns through Circle's real CCTP V2 to the forwarder with the on-chain hook", () => {
  const s = setup();
  const r = s.rescue(USDC(20));
  const res = ok(r.send());
  assert.equal(s.h.tokenBalance(s.vault), USDC(70));

  const msg = s.h.svm.getAccount(r.ev.publicKey);
  assert.ok(msg, "MessageSent account created");
  assert.ok(msg.owner.equals(MESSAGE_TRANSMITTER_V2));
  const data = Buffer.from(msg.data);
  assert.ok(data.includes(encodeHyperCoreHook(HL)), "hook with recipient and perps dex");
  assert.ok(data.includes(evmToPubkey(CCTP_FORWARDER_MAINNET).toBuffer()), "forwarder as mint recipient");
  // MessageSent: disc 8, rent_payer 32, created_at 8, message len 4; then CCTP V2 header: version, source, destination.
  const m = 52;
  assert.deepEqual([data.readUInt32BE(m + 4), data.readUInt32BE(m + 8)], [5, 19], "Solana domain 5 to HyperEVM 19");

  const [evt, ...rest] = parseRescueSent(res.logs);
  assert.equal(rest.length, 0);
  assert.ok(evt.reserve.equals(s.reserve) && evt.owner.equals(s.owner.publicKey));
  assert.deepEqual(
    [evt.hlRecipient, evt.amount, evt.maxFee, evt.pythPriceE8, evt.alarmPriceE8, evt.rescueCount],
    [HL, USDC(20), USDC(0.3), E8(69.9), E8(70), 1],
  );
  assert.equal(evt.pythPublishTime, s.h.now());
  const st = s.state();
  assert.deepEqual([st.rescueCount, st.totalRescued, st.windowSpent], [1, USDC(20), USDC(20)]);
  assert.equal(st.lastRescueTs, s.h.now());
});

test("rescue refuses a price above the alarm plus tolerance", () => {
  const s = setup();
  setPrice(s.h, s.price, { price: 75 });
  expectErrorCode(s.rescue(USDC(20)).send(), ERR.AlarmNotCrossed);
});

test("rescue refuses a stranger and a replaced keeper", () => {
  const s = setup();
  expectErrorCode(s.rescue(USDC(20), USDC(0.3), s.stranger).send(), ERR.NotKeeper);
  const next = Keypair.generate().publicKey;
  ok(
    s.h.send(
      [updateParamsIx({ owner: s.owner.publicKey, reserve: s.reserve, params: s.params({ keeper: next }) })],
      [s.owner],
    ),
  );
  expectErrorCode(s.rescue(USDC(20)).send(), ERR.NotKeeper);
});

test("rescue enforces the per-rescue cap, the fee cap and a non-zero amount", () => {
  const s = setup();
  expectErrorCode(s.rescue(USDC(51)).send(), ERR.OverRescueCap);
  expectErrorCode(s.rescue(USDC(20), USDC(0.6)).send(), ERR.FeeTooHigh);
  expectErrorCode(s.rescue(USDC(0.3), USDC(0.3)).send(), ERR.FeeTooHigh);
  expectErrorCode(s.rescue(0n).send(), ERR.ZeroAmount);
  assert.equal(s.h.tokenBalance(s.vault), USDC(90));
});

test("rescue rejects stale, wrong-feed, partially verified and fake price accounts", () => {
  const s = setup();
  const cases: [Parameters<typeof setPrice>[2], number][] = [
    [{ price: 69.9, publishTime: s.h.now() - 61n }, ERR.StalePrice],
    [{ price: 69.9, feed: BTC_FEED }, ERR.WrongPriceFeed],
    [{ price: 69.9, full: false }, ERR.PriceNotFullyVerified],
    [{ price: 69.9, owner: s.stranger.publicKey }, ERR.InvalidPriceAccount],
    [{ price: 69.9, owner: PROGRAM_ID }, ERR.InvalidPriceAccount],
    [{ price: 69.9, disc: [0, 0, 0, 0, 0, 0, 0, 0] }, ERR.InvalidPriceAccount],
  ];
  for (const [price, code] of cases) {
    setPrice(s.h, s.price, price);
    expectErrorCode(s.rescue(USDC(20)).send(), code);
  }
});

test("rescue is refused while paused", () => {
  const s = setup();
  ok(s.h.send([setPausedIx({ owner: s.owner.publicKey, reserve: s.reserve, paused: true })], [s.owner]));
  expectErrorCode(s.rescue(USDC(5)).send(), ERR.Paused);
});

test("rescue rejects a substituted CCTP program", () => {
  const s = setup();
  for (const i of [14, 15]) {
    // message_transmitter_program, token_messenger_minter_program
    const r = s.rescue(USDC(20));
    r.ix.keys[i].pubkey = Keypair.generate().publicKey;
    expectErrorCode(s.h.send([r.ix], [s.keeper, r.ev]), ERR.WrongProgram);
  }
});

test("rescue rate limits: cooldown, hourly window and its reset, vault balance", () => {
  const s = setup();
  const again = (secs: number, amount: number) => {
    s.h.advance(secs);
    setPrice(s.h, s.price, { price: 69.9 });
    return s.rescue(USDC(amount)).send();
  };
  ok(s.rescue(USDC(20)).send());
  expectErrorCode(again(5, 20), ERR.Cooldown);
  ok(again(30, 50)); // 70 of 80 this hour
  expectErrorCode(again(31, 11), ERR.OverHourlyCap);
  ok(again(3600, 5)); // new window
  assert.equal(s.h.tokenBalance(s.vault), USDC(15));
  expectErrorCode(again(31, 16), ERR.InsufficientReserve);
  const st = s.state();
  assert.deepEqual([st.rescueCount, st.totalRescued, st.windowSpent], [3, USDC(75), USDC(5)]);
});
