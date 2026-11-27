// The app's Solana money path (app/src/solana/chain.ts) over a fake RPC and a fake wallet that captures the
// transaction: which instructions, in what order, to which program, and every refusal before a signature.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, PublicKey, type Transaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DISC,
  PROGRAM_ID,
  PYTH_FEEDS,
  SIDE_LONG,
  SIDE_SHORT,
  USDC_MINT_DEVNET,
  coinFeed,
  evmBytes,
  initReserveIx,
  reservePda,
  updateParamsIx,
  vaultAta,
  type ReserveParams,
} from "../../sdk/src/program.js";
import type { RecipientCheck } from "../../sdk/src/recipient.js";
import {
  PRIORITY_MICROLAMPORTS,
  listReserves,
  pause,
  STALE_RESERVE,
  protect,
  raiseCaps,
  reserveFilters,
  withdrawFrom,
  type Rpc,
  type Signer,
} from "../../app/src/solana/chain.js";
import { GENESIS, type TalosConfig } from "../../app/src/solana/config.js";
import { capsFor, defaultAlarmPriceE8, paramsProblem } from "../../app/src/solana/params.js";

const KEEPER = Keypair.generate().publicKey;
const HL = "0x5632c831ae74093163f171e122199a244749e78e" as const;
const RESERVE_SIZE = 264;
const PAUSED_OFFSET = 8 + 32 + 20 + 32 + 1 + 110; // after discriminator, owner, recipient, mint, bump, params

const config = (over: Partial<TalosConfig> = {}): TalosConfig => ({
  keeper: KEEPER.toBase58(),
  programId: PROGRAM_ID.toBase58(),
  cluster: "devnet",
  testnetHl: false,
  markets: [{ coin: "SOL", pythFeedId: PYTH_FEEDS.SOL }],
  ...over,
});
const order = { coin: "SOL", side: "long" as const, hlUser: HL, liqPx: 60, mark: 80, amountUsdc: 5, shrink: false };

function params(over: Partial<ReserveParams> = {}): ReserveParams {
  return {
    keeper: KEEPER,
    pythFeedId: coinFeed("SOL"),
    side: SIDE_LONG,
    alarmPriceE8: 6_100_000_000n,
    priceToleranceBps: 50,
    maxPriceAgeSecs: 60,
    maxPerRescue: 5_000_000n,
    maxPerHour: 5_000_000n,
    cooldownSecs: 30,
    maxFeeCap: 500_000n,
    keeperAlarmMoveBps: 1000,
    shrinkOptIn: false,
    ...over,
  };
}

/** A Reserve account as the program lays it out; the params bytes come from the SDK's own init_reserve encoder. */
function reserveData(owner: PublicKey, p: ReserveParams, paused = false): Buffer {
  const ix = initReserveIx({ owner, hlRecipient: HL, params: p, mint: USDC_MINT_DEVNET });
  const head = Buffer.concat([
    Buffer.from(DISC.reserveAccount),
    owner.toBuffer(),
    evmBytes(HL),
    USDC_MINT_DEVNET.toBuffer(),
    Buffer.from([255]),
    ix.data.subarray(8 + 20),
  ]);
  const data = Buffer.concat([head, Buffer.alloc(RESERVE_SIZE - head.length)]);
  data[PAUSED_OFFSET] = paused ? 1 : 0;
  return data;
}

/** An SPL token account (165 bytes) holding `amount`: mint 0..32, owner 32..64, amount u64 at 64, state 1 at 108. */
function tokenData(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const b = Buffer.alloc(165);
  mint.toBuffer().copy(b, 0);
  owner.toBuffer().copy(b, 32);
  b.writeBigUInt64LE(amount, 64);
  b[108] = 1;
  return b;
}

interface Acc {
  data: Buffer;
  owner: PublicKey;
}

function rig(
  o: { usdc?: bigint | null; lamports?: number; reserve?: Buffer; genesis?: string; onSign?: () => void } = {},
) {
  const owner = Keypair.generate().publicKey;
  const accounts = new Map<string, Acc>();
  const usdc = o.usdc === undefined ? 100_000_000n : o.usdc;
  const ata = getAssociatedTokenAddressSync(USDC_MINT_DEVNET, owner);
  if (usdc !== null)
    accounts.set(ata.toBase58(), { data: tokenData(USDC_MINT_DEVNET, owner, usdc), owner: PublicKey.default });
  const reserve = reservePda(owner, HL, coinFeed("SOL"));
  const sent: Transaction[] = [];
  const raw: unknown[] = [];
  const gpa: unknown[] = [];
  const conn = {
    getAccountInfo: async (k: PublicKey) => accounts.get(k.toBase58()) ?? null,
    getBalance: async () => o.lamports ?? 1_000_000_000,
    getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 6960,
    getProgramAccounts: async (pid: PublicKey, cfg: unknown) => {
      gpa.push({ pid: pid.toBase58(), cfg });
      return [...accounts.entries()]
        .filter(([, a]) => a.owner.equals(PROGRAM_ID))
        .map(([k, a]) => ({ pubkey: new PublicKey(k), account: a }));
    },
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => accounts.get(k.toBase58()) ?? null),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    confirmTransaction: async () => ({ context: { slot: 1 }, value: { err: null } }),
    sendRawTransaction: async (_raw: Uint8Array, opts: unknown) => {
      raw.push(opts);
      return "sig";
    },
    getGenesisHash: async () => o.genesis ?? GENESIS.devnet,
  } as unknown as Rpc;
  const w: Signer = {
    publicKey: owner,
    // Signs only: a fake signed transaction whose bytes the fake RPC sends.
    signTransaction: async (tx) => {
      sent.push(tx);
      o.onSign?.();
      return { serialize: () => Buffer.alloc(0) } as unknown as Transaction;
    },
  };
  return { conn, w, owner, reserve, ata, accounts, sent, raw, gpa };
}

const okRecipient = async (): Promise<RecipientCheck> => ({ ok: true, role: "user", note: "" });
const disc = (data: Buffer) => [...data.subarray(0, 8)];

/** The Talos instructions of a sent transaction (after the priority fee), as discriminators, all to PROGRAM_ID. */
function talosIxs(tx: Transaction) {
  const [fee, ...rest] = tx.instructions;
  assert.ok(fee.programId.equals(ComputeBudgetProgram.programId), "the priority fee comes first");
  assert.equal(fee.data[0], 3); // SetComputeUnitPrice
  assert.equal(fee.data.readBigUInt64LE(1), BigInt(PRIORITY_MICROLAMPORTS));
  return rest;
}

test("a new reserve: one transaction, init_reserve then deposit, both to PROGRAM_ID, one feed for seed and args", async () => {
  const r = rig();
  const res = await protect(r.conn, r.w, config(), order, okRecipient);
  assert.equal(res.reserve, r.reserve.toBase58());
  assert.deepEqual(
    { created: res.created, unpaused: res.unpaused, alarmMoved: res.alarmMoved, alarmCrossed: res.alarmCrossed },
    { created: true, unpaused: false, alarmMoved: false, alarmCrossed: false },
  );
  assert.equal(r.sent.length, 1);
  const ixs = talosIxs(r.sent[0]);
  assert.deepEqual(
    ixs.map((i) => disc(i.data)),
    [DISC.initReserve, DISC.deposit],
  );
  for (const ix of ixs) assert.equal(ix.programId.toBase58(), PROGRAM_ID.toBase58());
  const init = ixs[0];
  assert.equal(init.keys[1].pubkey.toBase58(), r.reserve.toBase58()); // the PDA from the SDK feed
  const feedArg = init.data.subarray(8 + 20 + 32, 8 + 20 + 32 + 32); // after disc, recipient, keeper
  assert.equal(feedArg.toString("hex"), PYTH_FEEDS.SOL);
  assert.equal(new PublicKey(init.data.subarray(28, 60)).toBase58(), KEEPER.toBase58());
  assert.equal(ixs[1].data.readBigUInt64LE(8), 5_000_000n);
  // caps after disc, recipient, keeper, feed, side, alarm, tolerance, age: per-rescue the deposit, per-hour + fee room
  const caps = 8 + 20 + 32 + 32 + 1 + 8 + 2 + 4;
  assert.equal(init.data.readBigUInt64LE(caps), 5_000_000n);
  assert.equal(init.data.readBigUInt64LE(caps + 8), 5_250_000n);
  assert.equal(ixs[1].keys[3].pubkey.toBase58(), r.ata.toBase58()); // from the owner's USDC account
});

test("the wallet only signs: the app's own RPC sends the transaction, whatever network the wallet is on", async () => {
  const r = rig();
  await protect(r.conn, r.w, config(), order, okRecipient);
  assert.equal(r.sent.length, 1);
  assert.deepEqual(r.raw, [{ preflightCommitment: "confirmed" }]);
});

test("a hostile config never reaches the wallet: other program, other feed, unknown coin", async () => {
  const evil = Keypair.generate().publicKey.toBase58();
  const cases: [Partial<TalosConfig>, typeof order, RegExp][] = [
    [{ programId: evil }, order, /not the Talos program/],
    [{ markets: [{ coin: "SOL", pythFeedId: PYTH_FEEDS.BTC }] }, order, /feed is not Pyth's/],
    [{ markets: [{ coin: "DOGE", pythFeedId: PYTH_FEEDS.SOL }] }, { ...order, coin: "DOGE" }, /DOGE/],
  ];
  for (const [over, o, re] of cases) {
    const r = rig();
    await assert.rejects(protect(r.conn, r.w, config(over), o, okRecipient), re);
    assert.equal(r.sent.length, 0);
  }
  const r = rig();
  await assert.rejects(pause(r.conn, r.w, config({ programId: evil }), r.reserve, true), /not the Talos program/);
  await assert.rejects(listReserves(r.conn, config({ programId: evil }), r.owner), /not the Talos program/);
  assert.equal(r.sent.length + r.gpa.length, 0);
});

test("protect refuses before signing: no USDC account, too little USDC, no SOL, wrong cluster, bad recipient", async () => {
  const no = rig({ usdc: null });
  await assert.rejects(protect(no.conn, no.w, config(), order, okRecipient), /no USDC account.*faucet/);
  const low = rig({ usdc: 4_999_999n });
  await assert.rejects(protect(low.conn, low.w, config(), order, okRecipient), /holds 4\.999999 USDC/);
  const broke = rig({ lamports: 1000 });
  await assert.rejects(protect(broke.conn, broke.w, config(), order, okRecipient), /SOL for the reserve's rent/);
  const main = rig({ genesis: GENESIS.mainnet });
  await assert.rejects(protect(main.conn, main.w, config(), order, okRecipient), /not on devnet/);
  const t = rig();
  const missing = async (): Promise<RecipientCheck> => ({ ok: false, role: "missing", note: "no mainnet state" });
  await assert.rejects(protect(t.conn, t.w, config({ testnetHl: true }), order, missing), /no mainnet state/);
  for (const x of [no, low, broke, main, t]) assert.equal(x.sent.length, 0);
});

test("top-up of an existing reserve: resumes a paused one, moves the alarm only toward the mark, then deposits", async () => {
  // stored alarm 61.00; the new one for liq 60 is 60 / (1 - 0.014) = 60.85: lower, so it is left alone
  const r = rig();
  const roomy = { maxPerHour: 10_000_000n }; // per-hour above deposit + fee room, so the caps cover it (F-41)
  r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, params(roomy), true), owner: PROGRAM_ID });
  const res = await protect(r.conn, r.w, config(), order, okRecipient);
  assert.deepEqual([res.created, res.unpaused, res.alarmMoved, res.capsRaised], [false, true, false, null]);
  assert.deepEqual(
    talosIxs(r.sent[0]).map((i) => disc(i.data)),
    [DISC.setPaused, DISC.deposit],
  );
  assert.equal(talosIxs(r.sent[0])[0].data[8], 0); // set_paused(false)

  // stored alarm 60.00, not paused: the new 60.85 is nearer the mark of a long, so it moves
  const up = rig();
  up.accounts.set(up.reserve.toBase58(), {
    data: reserveData(up.owner, params({ ...roomy, alarmPriceE8: 6_000_000_000n })),
    owner: PROGRAM_ID,
  });
  const moved = await protect(up.conn, up.w, config(), order, okRecipient);
  assert.deepEqual([moved.unpaused, moved.alarmMoved], [false, true]);
  const ixs = talosIxs(up.sent[0]);
  assert.deepEqual(
    ixs.map((i) => disc(i.data)),
    [DISC.updateAlarm, DISC.deposit],
  );
  for (const ix of ixs) assert.equal(ix.programId.toBase58(), PROGRAM_ID.toBase58());
});

test("top-up refuses a reserve for the other side or with another keeper", async () => {
  const side = rig();
  side.accounts.set(side.reserve.toBase58(), {
    data: reserveData(side.owner, params({ side: SIDE_SHORT })),
    owner: PROGRAM_ID,
  });
  await assert.rejects(protect(side.conn, side.w, config(), order, okRecipient), /other side/);
  const other = rig();
  other.accounts.set(other.reserve.toBase58(), {
    data: reserveData(other.owner, params({ keeper: Keypair.generate().publicKey })),
    owner: PROGRAM_ID,
  });
  await assert.rejects(protect(other.conn, other.w, config(), order, okRecipient), /update_params/);
  assert.equal(side.sent.length + other.sent.length, 0);
});

test("protect flags an alarm the mark has already crossed", async () => {
  const r = rig();
  const res = await protect(r.conn, r.w, config(), { ...order, liqPx: 79.5, mark: 80 }, okRecipient);
  assert.equal(res.alarmCrossed, true);
});

test("withdrawFrom creates the owner's token account idempotently first, in the reserve's own mint", async () => {
  const r = rig();
  r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, params()), owner: PROGRAM_ID });
  await withdrawFrom(r.conn, r.w, config({ cluster: "devnet" }), r.reserve, 1.5);
  const ixs = talosIxs(r.sent[0]);
  assert.ok(ixs[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
  assert.equal(ixs[0].data[0], 1); // CreateIdempotent
  assert.equal(ixs[0].keys[1].pubkey.toBase58(), r.ata.toBase58());
  assert.equal(ixs[0].keys[3].pubkey.toBase58(), USDC_MINT_DEVNET.toBase58());
  assert.deepEqual(disc(ixs[1].data), DISC.withdraw);
  assert.equal(ixs[1].programId.toBase58(), PROGRAM_ID.toBase58());
  assert.equal(ixs[1].data.readBigUInt64LE(8), 1_500_000n);
  const stranger = rig();
  stranger.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, params()), owner: PROGRAM_ID });
  await assert.rejects(withdrawFrom(stranger.conn, stranger.w, config(), r.reserve, 1), /another wallet/);
  await assert.rejects(withdrawFrom(stranger.conn, stranger.w, config(), stranger.reserve, 1), /no Talos reserve/);
});

test("pause sends one set_paused to PROGRAM_ID", async () => {
  const r = rig();
  await pause(r.conn, r.w, config(), r.reserve, true);
  const [ix] = talosIxs(r.sent[0]);
  assert.deepEqual(disc(ix.data), DISC.setPaused);
  assert.equal(ix.data[8], 1);
  assert.equal(ix.programId.toBase58(), PROGRAM_ID.toBase58());
});

test("listReserves asks PROGRAM_ID for this owner's Reserve accounts and reads their vaults", async () => {
  const r = rig();
  r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, params()), owner: PROGRAM_ID });
  const vault = vaultAta(r.reserve, USDC_MINT_DEVNET);
  r.accounts.set(vault.toBase58(), {
    data: tokenData(USDC_MINT_DEVNET, r.reserve, 2_500_000n),
    owner: PublicKey.default,
  });
  const list = await listReserves(r.conn, config(), r.owner);
  assert.equal(list.length, 1);
  assert.equal(list[0].address.toBase58(), r.reserve.toBase58());
  assert.equal(list[0].vaultUsdc, 2.5);
  assert.equal(list[0].coin, "SOL");
  assert.deepEqual(r.gpa, [
    { pid: PROGRAM_ID.toBase58(), cfg: { commitment: "confirmed", filters: reserveFilters(r.owner) } },
  ]);
  assert.deepEqual(reserveFilters(r.owner), [
    { dataSize: 264 },
    { memcmp: { offset: 0, bytes: Buffer.from(DISC.reserveAccount).toString("base64"), encoding: "base64" } },
    { memcmp: { offset: 8, bytes: r.owner.toBase58() } },
  ]);
});

// F-41: a top-up raises the caps to the whole backup, in one update_params that keeps every other current param.
// Stored params unlike the app's defaults, so a field rebuilt from defaults instead of carried shows up as a diff.
const custom = (over: Partial<ReserveParams> = {}) =>
  params({
    priceToleranceBps: 77,
    maxPriceAgeSecs: 90,
    maxPerRescue: 2_000_000n,
    maxPerHour: 2_000_000n,
    cooldownSecs: 45,
    maxFeeCap: 1_000_000n,
    keeperAlarmMoveBps: 1500,
    shrinkOptIn: true,
    ...over,
  });

function withReserve(p: ReserveParams, o: { vault?: bigint; paused?: boolean } = {}) {
  const r = rig();
  r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, p, o.paused), owner: PROGRAM_ID });
  if (o.vault !== undefined)
    r.accounts.set(vaultAta(r.reserve, USDC_MINT_DEVNET).toBase58(), {
      data: tokenData(USDC_MINT_DEVNET, r.reserve, o.vault),
      owner: PublicKey.default,
    });
  return r;
}

/** The exact update_params bytes for `p`: the SDK's own encoder. */
const paramsBytes = (r: ReturnType<typeof rig>, p: ReserveParams) =>
  updateParamsIx({ owner: r.owner, reserve: r.reserve, params: p }).data.toString("hex");

test("top-up past the caps: update_params with the current params byte for byte, only the caps raised", async () => {
  // 2 USDC in the vault, caps 2, top-up 2: the backup is 4. Stored alarm 61.00 beats the new 60.85, so it stays.
  const stored = custom();
  const r = withReserve(stored, { vault: 2_000_000n });
  const res = await protect(r.conn, r.w, config(), { ...order, amountUsdc: 2 }, okRecipient);
  assert.deepEqual([res.alarmMoved, res.capsRaised], [false, { from: 2, to: 4 }]);
  const ixs = talosIxs(r.sent[0]);
  assert.deepEqual(
    ixs.map((i) => disc(i.data)),
    [DISC.updateParams, DISC.deposit],
  );
  assert.equal(
    ixs[0].data.toString("hex"),
    paramsBytes(r, { ...stored, maxPerRescue: 4_000_000n, maxPerHour: 4_200_000n }), // 4 + 5% fee room
  );
  assert.equal(ixs[0].data.subarray(8 + 32, 8 + 64).toString("hex"), PYTH_FEEDS.SOL); // the feed, unchanged
  assert.equal(new PublicKey(ixs[0].data.subarray(8, 40)).toBase58(), KEEPER.toBase58());
  assert.deepEqual(
    ixs[0].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [
      [r.owner.toBase58(), true, false],
      [r.reserve.toBase58(), false, true],
    ],
  );
  assert.equal(ixs[1].data.readBigUInt64LE(8), 2_000_000n);
});

test("top-up past the caps with a safer alarm: one update_params carries it, no separate update_alarm", async () => {
  const stored = custom({ alarmPriceE8: 6_000_000_000n }); // 60.00; the new 60.85 is nearer a long's mark
  const r = withReserve(stored, { vault: 2_000_000n });
  const res = await protect(r.conn, r.w, config(), { ...order, amountUsdc: 2 }, okRecipient);
  assert.deepEqual([res.alarmMoved, res.capsRaised], [true, { from: 2, to: 4 }]);
  const ixs = talosIxs(r.sent[0]);
  assert.deepEqual(
    ixs.map((i) => disc(i.data)),
    [DISC.updateParams, DISC.deposit],
  );
  const alarm = defaultAlarmPriceE8("SOL", "long", 60);
  assert.equal(
    ixs[0].data.toString("hex"),
    paramsBytes(r, { ...stored, alarmPriceE8: alarm, maxPerRescue: 4_000_000n, maxPerHour: 4_200_000n }),
  );
});

test("top-up within the caps adds no update_params; a paused one resumes first, then params, then deposit", async () => {
  const within = withReserve(custom({ maxPerRescue: 10_000_000n, maxPerHour: 10_000_000n }), { vault: 2_000_000n });
  const res = await protect(within.conn, within.w, config(), order, okRecipient); // 2 + 5 <= 10
  assert.equal(res.capsRaised, null);
  assert.deepEqual(
    talosIxs(within.sent[0]).map((i) => disc(i.data)),
    [DISC.deposit],
  );

  const paused = withReserve(custom(), { vault: 2_000_000n, paused: true });
  const p = await protect(paused.conn, paused.w, config(), order, okRecipient);
  assert.deepEqual([p.unpaused, p.capsRaised], [true, { from: 2, to: 7 }]);
  assert.deepEqual(
    talosIxs(paused.sent[0]).map((i) => disc(i.data)),
    [DISC.setPaused, DISC.updateParams, DISC.deposit],
  );
  assert.equal(
    talosIxs(paused.sent[0])[1].data.toString("hex"),
    paramsBytes(paused, { ...custom(), maxPerRescue: 7_000_000n, maxPerHour: 7_350_000n }),
  );
});

test("caps never go down: each is raised only to the backup, a higher one is kept", async () => {
  // per-rescue 3, per-hour 20, empty vault, top-up 5: per-rescue rises to 5, per-hour stays 20
  const stored = custom({ maxPerRescue: 3_000_000n, maxPerHour: 20_000_000n });
  const r = withReserve(stored);
  const res = await protect(r.conn, r.w, config(), order, okRecipient);
  assert.deepEqual(res.capsRaised, { from: 3, to: 5 });
  assert.equal(talosIxs(r.sent[0])[0].data.toString("hex"), paramsBytes(r, { ...stored, maxPerRescue: 5_000_000n }));
});

test("raiseCaps sends update_params alone, alarm and all else unchanged; refuses when the caps already cover", async () => {
  const stored = custom({ maxPerHour: 10_000_000n });
  const r = withReserve(stored, { vault: 4_000_000n });
  await raiseCaps(r.conn, r.w, config(), r.reserve);
  const ixs = talosIxs(r.sent[0]);
  assert.deepEqual(
    ixs.map((i) => disc(i.data)),
    [DISC.updateParams],
  );
  assert.equal(ixs[0].programId.toBase58(), PROGRAM_ID.toBase58());
  assert.equal(ixs[0].data.toString("hex"), paramsBytes(r, { ...stored, maxPerRescue: 4_000_000n }));

  const covered = withReserve(custom({ maxPerRescue: 5_000_000n, maxPerHour: 5_000_000n }), { vault: 4_000_000n });
  await assert.rejects(raiseCaps(covered.conn, covered.w, config(), covered.reserve), /already cover/);
  const stranger = rig();
  stranger.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, stored), owner: PROGRAM_ID });
  await assert.rejects(raiseCaps(stranger.conn, stranger.w, config(), r.reserve), /another wallet/);
  assert.equal(covered.sent.length + stranger.sent.length, 0);
});

test("capsFor: per-rescue the backup, per-hour the backup plus its fee room, so a full-backup rescue fits the keeper", () => {
  const p = (r: bigint, h: bigint, fee = 500_000n) => ({ maxPerRescue: r, maxPerHour: h, maxFeeCap: fee });
  assert.deepEqual(capsFor(p(2_000_000n, 2_000_000n), 4_000_000n), {
    maxPerRescue: 4_000_000n,
    maxPerHour: 4_200_000n,
  });
  assert.deepEqual(capsFor(p(2_000_000n, 2_000_000n, 100_000n), 4_000_000n), {
    maxPerRescue: 4_000_000n,
    maxPerHour: 4_100_000n, // the fee cap binds
  });
  assert.deepEqual(capsFor(p(5_000_000n, 5_000_000n), 5_000_000n), {
    maxPerRescue: 5_000_000n,
    maxPerHour: 5_250_000n,
  });
  assert.equal(capsFor(p(5_000_000n, 5_250_000n), 5_000_000n), null);
  assert.equal(capsFor(p(9_000_000n, 30_000_000n), 5_000_000n), null); // never lowered
  assert.deepEqual(capsFor(p(1n, 1n), 1n), { maxPerRescue: 1n, maxPerHour: 2n }); // ceil
  // keeper/src/rescue.ts: amount = min(vault, perRescue, hourlyLeft - feeRoom), feeRoom = min(fee cap, ceil(h*500/10500))
  for (const vault of [1_000_000n, 1_234_567n, 4_000_000n, 9_999_999n, 10_000_000n, 25_000_001n, 1_000_000_000n])
    for (const fee of [0n, 100_000n, 500_000n, 2_000_000n]) {
      const c = capsFor(p(1n, 1n, fee), vault);
      assert.ok(c && paramsProblem(params(c)) === null);
      const feeRoom = fee < (c.maxPerHour * 500n + 10_499n) / 10_500n ? fee : (c.maxPerHour * 500n + 10_499n) / 10_500n;
      const amount = [vault, c.maxPerRescue, c.maxPerHour - feeRoom].reduce((a, b) => (a < b ? a : b));
      assert.equal(amount, vault, `vault ${vault} fee cap ${fee}`);
    }
});

test("update_params is not sent if the keeper moved the alarm while the wallet was open", async () => {
  const stored = custom();
  for (const run of ["protect", "raiseCaps"] as const) {
    const r = rig({
      // the keeper's update_alarm lands between the read and the send
      onSign: () =>
        r.accounts.set(r.reserve.toBase58(), {
          data: reserveData(r.owner, { ...stored, alarmPriceE8: 6_150_000_000n }),
          owner: PROGRAM_ID,
        }),
    });
    r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, stored), owner: PROGRAM_ID });
    r.accounts.set(vaultAta(r.reserve, USDC_MINT_DEVNET).toBase58(), {
      data: tokenData(USDC_MINT_DEVNET, r.reserve, 4_000_000n),
      owner: PublicKey.default,
    });
    const go =
      run === "protect"
        ? protect(r.conn, r.w, config(), order, okRecipient)
        : raiseCaps(r.conn, r.w, config(), r.reserve);
    await assert.rejects(go, { message: STALE_RESERVE }, run);
    assert.equal(r.sent.length, 1, `${run}: the wallet signed`);
    assert.deepEqual(r.raw, [], `${run}: nothing was sent`);
  }
  assert.match(STALE_RESERVE, /keeper just moved your alarm\. Nothing was sent; try again/);
  // a top-up with no update_params is not held back by a keeper move
  const plain = rig({
    onSign: () =>
      plain.accounts.set(plain.reserve.toBase58(), {
        data: reserveData(
          plain.owner,
          custom({ maxPerRescue: 20_000_000n, maxPerHour: 30_000_000n, alarmPriceE8: 1n }),
        ),
        owner: PROGRAM_ID,
      }),
  });
  plain.accounts.set(plain.reserve.toBase58(), {
    data: reserveData(plain.owner, custom({ maxPerRescue: 20_000_000n, maxPerHour: 30_000_000n })),
    owner: PROGRAM_ID,
  });
  await protect(plain.conn, plain.w, config(), order, okRecipient);
  assert.equal(plain.raw.length, 1);
});

test("raiseCaps refuses a reserve that names another keeper, before the wallet", async () => {
  const r = withReserve(custom({ keeper: Keypair.generate().publicKey }), { vault: 4_000_000n });
  await assert.rejects(
    raiseCaps(r.conn, r.w, config(), r.reserve),
    /names keeper .* not this keeper's .*update_params/,
  );
  assert.equal(r.sent.length, 0);
});
