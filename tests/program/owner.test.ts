// Owner side of the talos program in LiteSVM: init_reserve, deposit, withdraw, update_params, set_paused, update_alarm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  AccountLayout,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ERR,
  SIDE_LONG,
  SIDE_SHORT,
  decodeReserve,
  depositIx,
  initReserveIx,
  reservePda,
  setPausedIx,
  updateAlarmIx,
  updateParamsIx,
  vaultAta,
  withdrawIx,
  type ReserveParams,
} from "../../sdk/src/program.js";
import { PROGRAM_ID, USDC_MINT, createSvm, expectErrorCode, type SendResult } from "../helpers/svm.js";

/** Anchor framework errors (anchor-lang ErrorCode). */
const CONSTRAINT_HAS_ONE = 2001;
const CONSTRAINT_ASSOCIATED = 2009;
const CONSTRAINT_ADDRESS = 2012;
const CONSTRAINT_TOKEN_OWNER = 2015;

const HL = "0x" + "11".repeat(20);
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const BTC_FEED = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
const USDC = (x: number) => BigInt(Math.round(x * 1e6));
const E8 = (x: number) => BigInt(Math.round(x * 1e8));
/** Rent-exempt minimum for an 82-byte SPL mint. */
const MINT_RENT_LAMPORTS = 1_461_600;
const ALARM_UPDATED = createHash("sha256").update("event:AlarmUpdated").digest().subarray(0, 8);

/** AlarmUpdated events from "Program data:" log lines. */
function alarmEvents(logs: string[]) {
  return logs.flatMap((l) => {
    const m = /^Program data: (.+)$/.exec(l);
    const b = m ? Buffer.from(m[1], "base64") : Buffer.alloc(0);
    if (!b.subarray(0, 8).equals(ALARM_UPDATED)) return [];
    return [{ byKeeper: b[40] === 1, old: b.readBigUInt64LE(41), new: b.readBigUInt64LE(49) }];
  });
}

function setup({ init = true } = {}) {
  const h = createSvm();
  const [owner, keeper, stranger] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  for (const k of [owner, keeper, stranger]) h.fundSol(k.publicKey);
  const mint = USDC_MINT.mainnet;
  const ownerUsdc = getAssociatedTokenAddressSync(mint, owner.publicKey);
  const strangerUsdc = getAssociatedTokenAddressSync(mint, stranger.publicKey);
  h.setTokenAccount(ownerUsdc, owner.publicKey, USDC(500));
  h.setTokenAccount(strangerUsdc, stranger.publicKey, 0n);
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
  const reserve = reservePda(owner.publicKey, HL, Buffer.from(SOL_FEED, "hex"));
  const vault = vaultAta(reserve);
  const init_ = (p = params(), hlRecipient = HL) =>
    h.send([initReserveIx({ owner: owner.publicKey, hlRecipient, params: p })], [owner]);
  if (init) assert.ok(init_().ok, "init_reserve");
  const state = () => decodeReserve(Buffer.from(h.svm.getAccount(reserve)!.data));
  const move = (ix: typeof depositIx, signer: Keypair, amount: bigint, ownerToken = ownerUsdc) =>
    h.send([ix({ owner: signer.publicKey, reserve, ownerToken, amount })], [signer]);
  return { h, owner, keeper, stranger, ownerUsdc, strangerUsdc, params, reserve, vault, init: init_, state, move };
}

const ok = (r: SendResult) => assert.ok(r.ok, `${r.err}\n${r.logs.slice(-8).join("\n")}`);

test("init_reserve stores the owner's rules and creates an empty vault", () => {
  const s = setup({ init: false });
  ok(s.init());
  const acc = s.h.svm.getAccount(s.reserve)!;
  assert.equal(acc.data.length, 264);
  assert.ok(acc.owner.equals(PROGRAM_ID));
  const r = s.state();
  assert.ok(r.owner.equals(s.owner.publicKey));
  assert.equal(r.hlRecipient, HL);
  assert.ok(r.mint.equals(USDC_MINT.mainnet));
  assert.deepEqual(
    { ...r.params, keeper: r.params.keeper.toBase58() },
    { ...s.params(), keeper: s.keeper.publicKey.toBase58() },
  );
  assert.equal(r.paused, false);
  assert.deepEqual([r.windowStart, r.windowSpent, r.lastRescueTs, r.rescueCount, r.totalRescued], [0n, 0n, 0n, 0, 0n]);
  assert.equal(r.lastAlarmUpdateTs, s.h.now());
  assert.deepEqual([r.alarmAnchorE8, r.alarmWindowStart], [E8(70), s.h.now()]);
  const vault = s.h.svm.getAccount(s.vault)!;
  assert.ok(vault.owner.equals(TOKEN_PROGRAM_ID));
  assert.ok(AccountLayout.decode(Buffer.from(vault.data)).owner.equals(s.reserve));
  assert.equal(s.h.tokenBalance(s.vault), 0n);
});

test("init_reserve rejects a zero recipient and a non-USDC mint", () => {
  const s = setup({ init: false });
  expectErrorCode(s.init(s.params(), "0x" + "00".repeat(20)), ERR.InvalidRecipient);

  const fakeMint = Keypair.generate().publicKey;
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: 0n,
      decimals: 6,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data,
  );
  s.h.svm.setAccount(fakeMint, {
    lamports: MINT_RENT_LAMPORTS,
    data,
    owner: TOKEN_PROGRAM_ID,
    executable: false,
    rentEpoch: 0,
  });
  const ix = initReserveIx({ owner: s.owner.publicKey, hlRecipient: HL, params: s.params(), mint: fakeMint });
  expectErrorCode(s.h.send([ix], [s.owner]), CONSTRAINT_ADDRESS);
});

test("init_reserve rejects each out-of-bounds parameter", () => {
  const s = setup({ init: false });
  const bad: [string, Partial<ReserveParams>][] = [
    ["side 2", { side: 2 }],
    ["alarm 0", { alarmPriceE8: 0n }],
    ["tolerance 201 bps", { priceToleranceBps: 201 }],
    ["price age 4 s", { maxPriceAgeSecs: 4 }],
    ["price age 121 s", { maxPriceAgeSecs: 121 }],
    ["max per rescue 0", { maxPerRescue: 0n }],
    ["hourly cap below per-rescue cap", { maxPerHour: USDC(49) }],
    ["cooldown 9 s", { cooldownSecs: 9 }],
    ["fee cap over 2 USDC", { maxFeeCap: 2_000_001n }],
    ["keeper move 2001 bps", { keeperAlarmMoveBps: 2001 }],
    ["default keeper", { keeper: PublicKey.default }],
  ];
  for (const [name, over] of bad) {
    assert.doesNotThrow(() => expectErrorCode(s.init(s.params(over)), ERR.InvalidParams), name);
  }
});

test("init_reserve accepts every parameter at its bound", () => {
  const edge = {
    priceToleranceBps: 200,
    cooldownSecs: 10,
    maxFeeCap: USDC(2),
    keeperAlarmMoveBps: 2000,
    maxPerHour: USDC(50),
  };
  for (const [maxPriceAgeSecs, side] of [
    [5, SIDE_LONG],
    [120, SIDE_SHORT],
  ]) {
    const s = setup({ init: false });
    ok(s.init(s.params({ ...edge, maxPriceAgeSecs, side })));
    assert.deepEqual([s.state().params.maxPriceAgeSecs, s.state().params.side], [maxPriceAgeSecs, side]);
  }
});

test("deposit moves USDC into the vault; zero and strangers are refused", () => {
  const s = setup();
  ok(s.move(depositIx, s.owner, USDC(100)));
  assert.equal(s.h.tokenBalance(s.vault), USDC(100));
  assert.equal(s.h.tokenBalance(s.ownerUsdc), USDC(400));
  expectErrorCode(s.move(depositIx, s.owner, 0n), ERR.ZeroAmount);
  expectErrorCode(s.move(depositIx, s.stranger, USDC(1), s.strangerUsdc), CONSTRAINT_HAS_ONE);
});

test("withdraw: owner only, within the vault, to their own token account, even while paused", () => {
  const s = setup();
  ok(s.move(depositIx, s.owner, USDC(100)));
  ok(s.move(withdrawIx, s.owner, USDC(10)));
  assert.equal(s.h.tokenBalance(s.vault), USDC(90));
  assert.equal(s.h.tokenBalance(s.ownerUsdc), USDC(410));
  expectErrorCode(s.move(withdrawIx, s.stranger, USDC(1), s.strangerUsdc), CONSTRAINT_HAS_ONE);
  expectErrorCode(s.move(withdrawIx, s.owner, 0n), ERR.ZeroAmount);
  expectErrorCode(s.move(withdrawIx, s.owner, USDC(90) + 1n), ERR.InsufficientReserve);
  expectErrorCode(s.move(withdrawIx, s.owner, USDC(1), s.strangerUsdc), CONSTRAINT_TOKEN_OWNER);

  // A substituted vault: another reserve's ATA, or a non-ATA token account the reserve owns.
  const other = vaultAta(reservePda(s.owner.publicKey, "0x" + "22".repeat(20), Buffer.from(SOL_FEED, "hex")));
  const loose = Keypair.generate().publicKey;
  s.h.setTokenAccount(
    other,
    reservePda(s.owner.publicKey, "0x" + "22".repeat(20), Buffer.from(SOL_FEED, "hex")),
    USDC(5),
  );
  s.h.setTokenAccount(loose, s.reserve, USDC(5));
  for (const [vault, code] of [
    [other, CONSTRAINT_TOKEN_OWNER],
    [loose, CONSTRAINT_ASSOCIATED],
  ] as const) {
    const ix = withdrawIx({ owner: s.owner.publicKey, reserve: s.reserve, ownerToken: s.ownerUsdc, amount: USDC(1) });
    ix.keys[2].pubkey = vault;
    expectErrorCode(s.h.send([ix], [s.owner]), code);
  }

  ok(s.h.send([setPausedIx({ owner: s.owner.publicKey, reserve: s.reserve, paused: true })], [s.owner]));
  ok(s.move(withdrawIx, s.owner, USDC(90)));
  assert.equal(s.h.tokenBalance(s.vault), 0n);
  assert.equal(s.h.tokenBalance(s.ownerUsdc), USDC(500));
});

test("update_params and set_paused: owner only, params validated", () => {
  const s = setup();
  const update = (signer: Keypair, params: ReserveParams) =>
    s.h.send([updateParamsIx({ owner: signer.publicKey, reserve: s.reserve, params })], [signer]);
  const pause = (signer: Keypair, paused: boolean) =>
    s.h.send([setPausedIx({ owner: signer.publicKey, reserve: s.reserve, paused })], [signer]);

  const next = s.params({ alarmPriceE8: E8(60), maxPerRescue: USDC(20), shrinkOptIn: true });
  const r = update(s.owner, next);
  ok(r);
  assert.deepEqual({ ...s.state().params, keeper: null }, { ...next, keeper: null });
  assert.deepEqual(alarmEvents(r.logs), [{ byKeeper: false, old: E8(70), new: E8(60) }]);
  expectErrorCode(update(s.owner, s.params({ priceToleranceBps: 201 })), ERR.InvalidParams);
  // The feed id is a seed of the reserve's address: changing it would leave the PDA unable to sign.
  expectErrorCode(update(s.owner, s.params({ pythFeedId: Buffer.from(BTC_FEED, "hex") })), ERR.FeedIdImmutable);
  assert.deepEqual(Buffer.from(s.state().params.pythFeedId), Buffer.from(SOL_FEED, "hex"));

  ok(pause(s.owner, true));
  assert.equal(s.state().paused, true);
  ok(pause(s.owner, false));
  assert.equal(s.state().paused, false);

  for (const signer of [s.keeper, s.stranger]) {
    expectErrorCode(update(signer, s.params({ maxPerRescue: USDC(80) })), CONSTRAINT_HAS_ONE);
    expectErrorCode(pause(signer, true), CONSTRAINT_HAS_ONE);
  }
  assert.equal(s.state().params.maxPerRescue, USDC(20));
});

test("one reserve per market: the same owner and recipient open a SOL and a BTC reserve, each signs for its vault", () => {
  const s = setup();
  const btcFeed = Buffer.from(BTC_FEED, "hex");
  const btc = reservePda(s.owner.publicKey, HL, btcFeed);
  assert.ok(!btc.equals(s.reserve), "the feed id is part of the address");
  ok(s.init(s.params({ pythFeedId: btcFeed, side: SIDE_SHORT, alarmPriceE8: E8(98_000) })));
  assert.equal(s.init().ok, false, "SOL again: that reserve already exists");
  ok(s.move(depositIx, s.owner, USDC(10)));
  const btcMove = (ix: typeof depositIx, amount: bigint) =>
    s.h.send([ix({ owner: s.owner.publicKey, reserve: btc, ownerToken: s.ownerUsdc, amount })], [s.owner]);
  ok(btcMove(depositIx, USDC(7)));
  ok(btcMove(withdrawIx, USDC(3)));
  assert.equal(s.h.tokenBalance(vaultAta(btc)), USDC(4));
  assert.equal(s.h.tokenBalance(s.vault), USDC(10));
  const b = decodeReserve(Buffer.from(s.h.svm.getAccount(btc)!.data));
  assert.deepEqual([b.params.side, Buffer.from(b.params.pythFeedId)], [SIDE_SHORT, btcFeed]);
  // The SOL reserve can't empty its BTC sibling's vault: that ATA belongs to the other reserve.
  const ix = withdrawIx({ owner: s.owner.publicKey, reserve: s.reserve, ownerToken: s.ownerUsdc, amount: USDC(1) });
  ix.keys[2].pubkey = vaultAta(btc);
  expectErrorCode(s.h.send([ix], [s.owner]), CONSTRAINT_TOKEN_OWNER);
  assert.equal(s.h.tokenBalance(vaultAta(btc)), USDC(4));
});

const alarmer = (s: ReturnType<typeof setup>) => (signer: Keypair, price: number) =>
  s.h.send([updateAlarmIx({ signer: signer.publicKey, reserve: s.reserve, alarmPriceE8: E8(price) })], [signer]);

test("update_alarm: keeper stays within the band and interval; owner sets any alarm", () => {
  const s = setup();
  const alarm = alarmer(s);

  expectErrorCode(alarm(s.keeper, 66.5), ERR.AlarmMoveTooLarge); // within 30 s of init
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 62.9), ERR.AlarmMoveTooLarge); // over 10%
  const r = alarm(s.keeper, 66.5);
  ok(r);
  assert.deepEqual(alarmEvents(r.logs), [{ byKeeper: true, old: E8(70), new: E8(66.5) }]);
  assert.equal(s.state().lastAlarmUpdateTs, s.h.now());
  s.h.advance(5);
  expectErrorCode(alarm(s.keeper, 67), ERR.AlarmMoveTooLarge); // 5 s after the last move
  s.h.advance(25);
  ok(alarm(s.keeper, 63)); // exactly 10% from the anchor, 70
  assert.equal(s.state().params.alarmPriceE8, E8(63));

  expectErrorCode(alarm(s.stranger, 60), ERR.NotOwnerOrKeeper);
  expectErrorCode(alarm(s.owner, 0), ERR.InvalidParams);
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 0), ERR.InvalidParams);

  const o = alarm(s.owner, 50); // no step limit and no interval for the owner
  ok(o);
  assert.deepEqual(alarmEvents(o.logs), [{ byKeeper: false, old: E8(63), new: E8(50) }]);
  ok(alarm(s.owner, 120));
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 132.1), ERR.AlarmMoveTooLarge); // over 10% upward
  const st = s.state();
  assert.equal(st.params.alarmPriceE8, E8(120));
  assert.equal(st.hlRecipient, HL);
});

test("keeper drift is bounded per hour from the anchor", () => {
  const s = setup();
  const alarm = alarmer(s);
  const start = s.h.now();
  // Alarm 70 at 10%: the band is [63, 77] for the whole first hour, however the steps chain.
  s.h.advance(30);
  ok(alarm(s.keeper, 66.5));
  s.h.advance(30);
  ok(alarm(s.keeper, 63)); // exactly on the bound
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 62.99), ERR.AlarmMoveTooLarge); // a 0.02% step, but past the band
  ok(alarm(s.keeper, 77)); // a 22% step, still inside the band
  assert.deepEqual([s.state().alarmAnchorE8, s.state().alarmWindowStart], [E8(70), start]);

  // The window expires an hour after it started; the next keeper step re-anchors to the alarm then, 77.
  s.h.advance(Number(start - s.h.now()) + 3_599);
  expectErrorCode(alarm(s.keeper, 84), ERR.AlarmMoveTooLarge);
  s.h.advance(1);
  ok(alarm(s.keeper, 84));
  assert.deepEqual([s.state().alarmAnchorE8, s.state().alarmWindowStart], [E8(77), s.h.now()]);
  s.h.advance(30);
  ok(alarm(s.keeper, 84.7)); // exactly 10% above 77
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 69.29), ERR.AlarmMoveTooLarge); // just past 10% below 77
  assert.equal(s.state().params.alarmPriceE8, E8(84.7));
});

test("owner alarm writes are unrestricted and re-anchor the keeper's band", () => {
  const s = setup();
  const alarm = alarmer(s);
  s.h.advance(30);
  ok(alarm(s.keeper, 66.5));
  ok(alarm(s.owner, 100)); // no interval, 43% away
  assert.deepEqual([s.state().alarmAnchorE8, s.state().alarmWindowStart], [E8(100), s.h.now()]);
  s.h.advance(30);
  ok(alarm(s.keeper, 110));
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 110.01), ERR.AlarmMoveTooLarge);

  ok(
    s.h.send(
      [updateParamsIx({ owner: s.owner.publicKey, reserve: s.reserve, params: s.params({ alarmPriceE8: E8(50) }) })],
      [s.owner],
    ),
  );
  assert.deepEqual([s.state().alarmAnchorE8, s.state().alarmWindowStart], [E8(50), s.h.now()]);
  s.h.advance(30);
  ok(alarm(s.keeper, 45));
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 44.99), ERR.AlarmMoveTooLarge);

  // A params write that keeps the alarm (45) doesn't re-anchor, so it gives a stolen keeper no fresh band.
  const anchored = s.state().alarmWindowStart;
  const params = s.params({ alarmPriceE8: E8(45) });
  ok(s.h.send([updateParamsIx({ owner: s.owner.publicKey, reserve: s.reserve, params })], [s.owner]));
  assert.deepEqual([s.state().alarmAnchorE8, s.state().alarmWindowStart], [E8(50), anchored]);
  s.h.advance(30);
  expectErrorCode(alarm(s.keeper, 44.99), ERR.AlarmMoveTooLarge);
});
