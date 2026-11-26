// SDK encoding for the talos program: discriminators, Borsh arg layout, PDAs, decoder, error codes. Any OS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DISC,
  ERR,
  PROGRAM_ID,
  SIDE_SHORT,
  USDC_MINT_DEVNET,
  USDC_MINT_MAINNET,
  decodeReserve,
  depositIx,
  evmBytes,
  feedIdBytes,
  initReserveIx,
  reservePda,
  setPausedIx,
  updateAlarmIx,
  updateParamsIx,
  vaultAta,
  withdrawIx,
  type ReserveParams,
} from "../../sdk/src/program.js";

const disc = (preimage: string) => createHash("sha256").update(preimage).digest().subarray(0, 8);
const src = (f: string) => readFileSync(new URL(`../../programs/talos/src/${f}`, import.meta.url), "utf8");

const HL = "0x" + "ab".repeat(20);
const owner = Keypair.generate().publicKey;
const reserve = reservePda(owner, HL);
const params: ReserveParams = {
  keeper: Keypair.generate().publicKey,
  pythFeedId: Buffer.alloc(32, 7),
  side: SIDE_SHORT,
  alarmPriceE8: 7_000_000_000n,
  priceToleranceBps: 50,
  maxPriceAgeSecs: 60,
  maxPerRescue: 50_000_000n,
  maxPerHour: 80_000_000n,
  cooldownSecs: 30,
  maxFeeCap: 500_000n,
  keeperAlarmMoveBps: 1000,
  shrinkOptIn: true,
};
const PARAMS_LEN = 110;
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};

test("instruction discriminators are sha256('global:<name>')[..8] and args follow in Borsh order", () => {
  const move = { owner, reserve, ownerToken: owner, amount: 12_345n };
  const cases = [
    { name: "init_reserve", ix: initReserveIx({ owner, hlRecipient: HL, params }), len: 8 + 20 + PARAMS_LEN },
    { name: "deposit", ix: depositIx(move), args: u64(12_345n) },
    { name: "withdraw", ix: withdrawIx(move), args: u64(12_345n) },
    { name: "update_params", ix: updateParamsIx({ owner, reserve, params }), len: 8 + PARAMS_LEN },
    { name: "set_paused", ix: setPausedIx({ owner, reserve, paused: true }), args: Buffer.from([1]) },
    { name: "update_alarm", ix: updateAlarmIx({ signer: owner, reserve, alarmPriceE8: 99n }), args: u64(99n) },
  ];
  for (const { name, ix, args, len } of cases) {
    assert.deepEqual(ix.data.subarray(0, 8), disc(`global:${name}`), name);
    if (args) assert.deepEqual(ix.data.subarray(8), args, name);
    if (len) assert.equal(ix.data.length, len, name);
    assert.ok(ix.programId.equals(PROGRAM_ID), name);
  }
  const init = initReserveIx({ owner, hlRecipient: HL, params }).data;
  assert.deepEqual(init.subarray(8, 28), evmBytes(HL));
  assert.deepEqual(init.subarray(28, 60), params.keeper.toBuffer());
});

test("decodeReserve round-trips a Reserve account and rejects other discriminators", () => {
  assert.deepEqual(Buffer.from(DISC.reserveAccount), disc("account:Reserve"));
  const mint = USDC_MINT_DEVNET;
  const body = Buffer.concat([
    owner.toBuffer(),
    evmBytes(HL),
    mint.toBuffer(),
    Buffer.from([254]),
    updateParamsIx({ owner, reserve, params }).data.subarray(8),
    Buffer.from([1]),
    u64(1n),
    u64(2n),
    u64(3n),
    u64(4n),
    Buffer.from([5, 0, 0, 0]),
    u64(6n),
  ]);
  assert.equal(body.length, 240);
  const r = decodeReserve(Buffer.concat([disc("account:Reserve"), body]));
  assert.deepEqual(r, {
    owner,
    hlRecipient: HL,
    mint,
    bump: 254,
    params: { ...params, pythFeedId: Buffer.from(params.pythFeedId) },
    paused: true,
    windowStart: 1n,
    windowSpent: 2n,
    lastRescueTs: 3n,
    lastAlarmUpdateTs: 4n,
    rescueCount: 5,
    totalRescued: 6n,
  });
  assert.throws(() => decodeReserve(Buffer.concat([disc("account:Other"), body])), /not a Reserve account/);
});

test("reservePda and vaultAta follow the program's seeds", () => {
  const [expected] = PublicKey.findProgramAddressSync(
    [Buffer.from("reserve"), owner.toBuffer(), Buffer.alloc(20, 0xab)],
    PROGRAM_ID,
  );
  assert.ok(reserve.equals(expected));
  assert.ok(reservePda(owner, HL.toUpperCase().replace("0X", "0x")).equals(expected), "case-insensitive");
  assert.ok(vaultAta(reserve).equals(getAssociatedTokenAddressSync(USDC_MINT_MAINNET, reserve, true)));
  assert.ok(vaultAta(reserve, USDC_MINT_DEVNET).equals(getAssociatedTokenAddressSync(USDC_MINT_DEVNET, reserve, true)));
});

test("evmBytes and feedIdBytes reject malformed hex", () => {
  assert.deepEqual(evmBytes("0x" + "aB".repeat(20)), Buffer.alloc(20, 0xab));
  assert.throws(() => evmBytes("0x" + "ab".repeat(19)), /not an EVM address/);
  assert.throws(() => evmBytes("0x" + "zz".repeat(20)), /not an EVM address/);
  assert.deepEqual(feedIdBytes("ef".repeat(32)), Buffer.alloc(32, 0xef));
  assert.throws(() => feedIdBytes("e".repeat(63)), /not a Pyth feed id/);
});

test("ERR matches the ReserveError variant order and PROGRAM_ID matches declare_id!", () => {
  const body = /pub enum ReserveError \{([\s\S]*?)\n\}/.exec(src("errors.rs"))![1];
  const variants = [...body.matchAll(/^\s*([A-Z]\w*),\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(
    Object.entries(ERR),
    variants.map((v, i) => [v, 6000 + i]),
  );
  assert.equal(/declare_id!\("(\w+)"\)/.exec(src("lib.rs"))![1], PROGRAM_ID.toBase58());
});
