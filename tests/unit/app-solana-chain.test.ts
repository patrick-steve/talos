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
  vaultAta,
  type ReserveParams,
} from "../../sdk/src/program.js";
import type { RecipientCheck } from "../../sdk/src/recipient.js";
import {
  PRIORITY_MICROLAMPORTS,
  listReserves,
  pause,
  protect,
  reserveFilters,
  withdrawFrom,
  type Rpc,
  type Signer,
} from "../../app/src/solana/chain.js";
import { GENESIS, type TalosConfig } from "../../app/src/solana/config.js";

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

function rig(o: { usdc?: bigint | null; lamports?: number; reserve?: Buffer; genesis?: string } = {}) {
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
  r.accounts.set(r.reserve.toBase58(), { data: reserveData(r.owner, params(), true), owner: PROGRAM_ID });
  const res = await protect(r.conn, r.w, config(), order, okRecipient);
  assert.deepEqual([res.created, res.unpaused, res.alarmMoved], [false, true, false]);
  assert.deepEqual(
    talosIxs(r.sent[0]).map((i) => disc(i.data)),
    [DISC.setPaused, DISC.deposit],
  );
  assert.equal(talosIxs(r.sent[0])[0].data[8], 0); // set_paused(false)

  // stored alarm 60.00, not paused: the new 60.85 is nearer the mark of a long, so it moves
  const up = rig();
  up.accounts.set(up.reserve.toBase58(), {
    data: reserveData(up.owner, params({ alarmPriceE8: 6_000_000_000n })),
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
