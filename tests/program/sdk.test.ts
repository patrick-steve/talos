// The README's "For wallets" snippet, run verbatim in LiteSVM against Circle's mainnet CCTP V2 programs:
// protect() -> wallet signs -> getReserve() -> a rescue fires -> onRescue() hears it -> setPaused() / withdraw().
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, type Connection, type LogsCallback } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getReserve, rescueIx, setPaused, withdraw, type RescueNotice } from "@talos/sdk";
import { setPrice } from "../helpers/pyth.js";
import { USDC_MINT, createSvm } from "../helpers/svm.js";

const USDC = (x: number) => BigInt(Math.round(x * 1e6));
const h = createSvm();
const trader = Keypair.generate();
const keeperKey = Keypair.generate();
for (const k of [trader, keeperKey]) h.fundSol(k.publicKey);
const traderUsdc = getAssociatedTokenAddressSync(USDC_MINT.mainnet, trader.publicKey);
h.setTokenAccount(traderUsdc, trader.publicKey, USDC(200));

// The snippet's free names, over LiteSVM: a Connection-shaped reader whose log subscription we drive by hand,
// and a wallet that signs with the trader's key.
const ws: { handler?: LogsCallback } = {};
const connection: Pick<Connection, "getAccountInfo" | "onLogs" | "removeOnLogsListener"> = {
  getAccountInfo: async (k) => {
    const a = h.svm.getAccount(k);
    return a && { ...a, data: Buffer.from(a.data) };
  },
  onLogs: (_filter, cb) => {
    ws.handler = cb;
    return 1;
  },
  removeOnLogsListener: async () => {
    delete ws.handler;
  },
};
const wallet = {
  publicKey: trader.publicKey,
  async sendTransaction(tx: Transaction, _connection: unknown) {
    const r = h.send(tx.instructions, [trader]);
    if (!r.ok) throw new Error(`${r.err}\n${r.logs.slice(-8).join("\n")}`);
    return "sig-from-litesvm";
  },
};
const hlUser = "0x5632c831ae74093163f171e122199a244749e78e";
const keeper = keeperKey.publicKey;
const notices: RescueNotice[] = [];
const notify = (r: RescueNotice) => notices.push(r);

// ---- README "For wallets", verbatim ----
import { Transaction } from "@solana/web3.js";
import { onRescue, protect } from "@talos/sdk";

const { instructions, reserve, alarmPrice, created } = await protect(connection, {
  owner: wallet.publicKey,
  hlUser, // rescues can only ever go to this address
  coin: "SOL",
  side: "long",
  liqPx: 60.8,
  keeper,
  depositUsdc: 50,
});
await wallet.sendTransaction(new Transaction().add(...instructions), connection);
const stop = onRescue(connection, notify, { hlUser }); // stop() unsubscribes
// ---- end of snippet ----

const vaultUsdc = async () => (await getReserve(connection, trader.publicKey, hlUser, "SOL"))?.vaultUsdc;
let rescueLogs: string[] = [];

test("protect: one signature creates the reserve and deposits 50 USDC", async () => {
  assert.equal(instructions.length, 2);
  assert.ok(created);
  assert.equal(await vaultUsdc(), 50);
});

test("protect: initial alarm is the SOL floor (1.4%) above liquidation", () => {
  assert.ok(Math.abs(alarmPrice - 60.8 / (1 - 0.014)) < 1e-9);
});

test("getReserve: vault 50 USDC, recipient fixed to hlUser, address is the reserve, documented defaults", async () => {
  const v = await getReserve(connection, trader.publicKey, hlUser, "SOL");
  assert.ok(v);
  assert.deepEqual([v.vaultUsdc, v.account.hlRecipient, v.address.toBase58()], [50, hlUser, reserve.toBase58()]);
  const { keeper: _k, pythFeedId: _f, side: _s, alarmPriceE8: _a, ...caps } = v.account.params;
  assert.deepEqual(caps, {
    priceToleranceBps: 50,
    maxPriceAgeSecs: 60,
    maxPerRescue: USDC(50),
    maxPerHour: USDC(100),
    cooldownSecs: 30,
    maxFeeCap: USDC(0.5),
    keeperAlarmMoveBps: 1000,
    shrinkOptIn: false,
  });
  assert.equal(await getReserve(connection, Keypair.generate().publicKey, hlUser, "SOL"), null);
});

test("protect again: tops up to 60 and re-aims the alarm instead of re-creating", async () => {
  const again = await protect(connection, {
    owner: trader.publicKey,
    hlUser,
    coin: "SOL",
    side: "long",
    liqPx: 58,
    keeper,
    depositUsdc: 10,
  });
  assert.equal(again.created, false);
  await wallet.sendTransaction(new Transaction().add(...again.instructions), connection);
  const v = await getReserve(connection, trader.publicKey, hlUser, "SOL");
  assert.equal(v?.vaultUsdc, 60);
  assert.equal(v?.account.params.alarmPriceE8, BigInt(Math.round((58 / 0.986) * 1e8)));
});

test("protect rejects an unknown coin and non-positive amounts", async () => {
  const o = { owner: trader.publicKey, hlUser, coin: "SOL", side: "long" as const, liqPx: 60, keeper, depositUsdc: 5 };
  await assert.rejects(protect(connection, { ...o, coin: "DOGE" }), /no price feed for DOGE/);
  await assert.rejects(protect(connection, { ...o, liqPx: 0 }), /must be positive/);
  await assert.rejects(protect(connection, { ...o, depositUsdc: -1 }), /must be positive/);
});

test("protect: another coin on the same account is a new reserve; the other side is refused", async () => {
  const o = { owner: trader.publicKey, hlUser, coin: "SOL", side: "long" as const, liqPx: 60, keeper, depositUsdc: 5 };
  const btc = await protect(connection, { ...o, coin: "BTC", side: "short", liqPx: 98_000 });
  assert.equal(btc.created, true);
  assert.ok(!btc.reserve.equals(reserve), "one reserve per market");
  await wallet.sendTransaction(new Transaction().add(...btc.instructions), connection);
  const v = await getReserve(connection, trader.publicKey, hlUser, "BTC");
  assert.deepEqual([v?.address.toBase58(), v?.vaultUsdc, v?.account.params.side], [btc.reserve.toBase58(), 5, 1]);
  assert.equal(await vaultUsdc(), 60, "the SOL reserve is untouched");
  await assert.rejects(protect(connection, { ...o, side: "short", liqPx: 70 }), /protects the other side/);
});

test("onRescue: fires once with amount 50 and price 58.5 after a real CCTP V2 rescue", () => {
  const price = Keypair.generate().publicKey;
  setPrice(h, price, { price: 58.5 });
  const ev = Keypair.generate();
  const ix = rescueIx({
    keeper,
    reserve,
    priceUpdate: price,
    messageSentEventData: ev.publicKey,
    amount: USDC(50),
    maxFee: USDC(0.3),
  });
  const r = h.send([ix], [keeperKey, ev]);
  assert.ok(r.ok, `${r.err}\n${r.logs.slice(-8).join("\n")}`);
  rescueLogs = r.logs;
  assert.ok(ws.handler, "snippet subscribed");
  ws.handler({ err: null, logs: r.logs, signature: "sig-from-litesvm" }, { slot: 0 });
  assert.equal(notices.length, 1);
  assert.deepEqual(
    [notices[0].amountUsdc, notices[0].price, notices[0].hlRecipient, notices[0].maxFeeUsdc],
    [50, 58.5, hlUser, 0.3],
  );
  assert.ok(notices[0].reserve.equals(reserve), "names the reserve that paid");
});

test("onRescue ignores other HyperCore addresses, other reserves and failed transactions; hlUser case and 0x don't matter", () => {
  const heard: RescueNotice[] = [];
  const subs: LogsCallback[] = [];
  const fake = { onLogs: (_f: unknown, cb: LogsCallback) => subs.push(cb), removeOnLogsListener: async () => {} };
  onRescue(fake, (r) => heard.push(r), { hlUser: "0x" + "11".repeat(20) });
  onRescue(fake, (r) => heard.push(r));
  onRescue(fake, (r) => heard.push(r), { hlUser: "0x" + hlUser.slice(2).toUpperCase() });
  onRescue(fake, (r) => heard.push(r), { hlUser: hlUser.slice(2) });
  subs[0]({ err: null, logs: rescueLogs, signature: "a" }, { slot: 0 });
  subs[1]({ err: { InstructionError: [0, "Custom"] }, logs: rescueLogs, signature: "b" }, { slot: 0 });
  assert.equal(heard.length, 0);
  for (const s of subs.slice(1)) s({ err: null, logs: rescueLogs, signature: "c" }, { slot: 0 });
  assert.equal(heard.length, 3);
  const byReserve: RescueNotice[] = [];
  onRescue(fake, (r) => byReserve.push(r), { reserve: Keypair.generate().publicKey });
  onRescue(fake, (r) => byReserve.push(r), { hlUser, reserve });
  for (const s of subs.slice(-2)) s({ err: null, logs: rescueLogs, signature: "d" }, { slot: 0 });
  assert.deepEqual(
    byReserve.map((r) => r.reserve.toBase58()),
    [reserve.toBase58()],
  );
  assert.throws(() => onRescue(fake, () => {}, { hlUser: "0x1234" }), /not an EVM address/);
});

test("onRescue: the unsubscribe function removes the listener", async () => {
  await stop();
  assert.equal(ws.handler, undefined);
});

test("setPaused pauses; withdraw takes the last 10 USDC back while paused", async () => {
  await wallet.sendTransaction(
    new Transaction().add(setPaused({ owner: trader.publicKey, hlUser, coin: "SOL", paused: true })),
    0,
  );
  assert.equal((await getReserve(connection, trader.publicKey, hlUser, "SOL"))?.account.paused, true);
  await wallet.sendTransaction(
    new Transaction().add(withdraw({ owner: trader.publicKey, hlUser, coin: "SOL", amountUsdc: 10 })),
    0,
  );
  assert.equal(await vaultUsdc(), 0);
  assert.equal(h.tokenBalance(traderUsdc), USDC(145)); // the BTC reserve still holds its 5
});

test("README's For wallets block and docs/sdk.md's integration block appear verbatim in this file", () => {
  const self = readFileSync(new URL(import.meta.url), "utf8");
  const blocks = [
    /## For wallets[\s\S]*?```ts\n([\s\S]*?)```/.exec(
      readFileSync(new URL("../../README.md", import.meta.url), "utf8"),
    ),
    /## The integration[\s\S]*?```ts\n([\s\S]*?)```/.exec(
      readFileSync(new URL("../../docs/sdk.md", import.meta.url), "utf8"),
    ),
  ];
  for (const b of blocks) {
    assert.ok(b, "README and docs/sdk.md each have the ts block");
    assert.ok(self.includes(b[1]));
  }
});
