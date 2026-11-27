// The app's Solana side, its pure parts: USDC rounding, the params useProtect signs (against the program's own
// ReserveParams::validate limits), the first alarm, the funds check, error wording and the /config parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { FLOORS, alarmPriceFromLiq } from "../../sdk/src/alarm.js";
import { ERR, PROGRAM_ID, PYTH_FEEDS, SIDE_LONG, SIDE_SHORT } from "../../sdk/src/program.js";
import {
  APP_DEFAULTS,
  LIMITS,
  alarmCrossed,
  alarmSafer,
  buildReserveParams,
  capsFor,
  defaultAlarmPriceE8,
  explainError,
  fromBaseUnits,
  fundsProblem,
  paramsProblem,
  previewAlarm,
  toBaseUnits,
} from "../../app/src/solana/params.js";
import { coinForFeed, marketFor, parseConfig, rpcFor } from "../../app/src/solana/config.js";

const keeper = Keypair.generate().publicKey;
const base = {
  keeper,
  coin: "SOL",
  side: "long" as const,
  liqPx: 60.8,
  mark: 80,
  amountUsdc: 50,
  shrink: false,
};

test("toBaseUnits rounds to the nearest 1e-6 USDC and refuses bad amounts", () => {
  assert.equal(toBaseUnits(50), 50_000_000n);
  assert.equal(toBaseUnits(0.1 + 0.2), 300_000n); // 0.30000000000000004
  assert.equal(toBaseUnits(1.005), 1_005_000n);
  assert.equal(toBaseUnits(0.0000004), 0n);
  assert.equal(toBaseUnits(12.3456789), 12_345_679n);
  assert.equal(fromBaseUnits(12_345_679n), 12.345679);
  for (const bad of [-1, NaN, Infinity, 1e10]) assert.throws(() => toBaseUnits(bad), RangeError);
});

test("the first alarm sits at the market floor from liquidation", () => {
  // long: liq / (1 - floor); short: liq / (1 + floor); 1e-8 fixed point
  assert.equal(defaultAlarmPriceE8("sol", "long", 60.8), BigInt(Math.round((60.8 / (1 - FLOORS.SOL)) * 1e8)));
  assert.equal(defaultAlarmPriceE8("BTC", "short", 120_000), BigInt(Math.round((120_000 / 1.01) * 1e8)));
  assert.equal(
    defaultAlarmPriceE8("ETH", "long", 3000),
    BigInt(Math.round(alarmPriceFromLiq("long", 3000, FLOORS.ETH) * 1e8)),
  );
  const long = Number(defaultAlarmPriceE8("SOL", "long", 60.8)) / 1e8;
  assert.ok(long > 60.8 && long < 62, "a long's alarm is just above its liquidation price");
  const short = Number(defaultAlarmPriceE8("SOL", "short", 100)) / 1e8;
  assert.ok(short < 100 && short > 98, "a short's alarm is just below its liquidation price");
});

test("buildReserveParams gives the documented defaults, and the program would accept them", () => {
  const p = buildReserveParams(base);
  assert.ok(p.keeper.equals(keeper));
  assert.equal(Buffer.from(p.pythFeedId).toString("hex"), PYTH_FEEDS.SOL);
  assert.equal(p.side, SIDE_LONG);
  assert.equal(p.alarmPriceE8, defaultAlarmPriceE8("SOL", "long", 60.8));
  assert.equal(p.maxPerRescue, 50_000_000n);
  assert.equal(p.maxPerHour, 50_500_000n); // + min(0.5 USDC fee cap, 5% of 50): room for the rescue fee (F-41)
  const small = buildReserveParams({ ...base, amountUsdc: 2 });
  assert.deepEqual([small.maxPerRescue, small.maxPerHour], [2_000_000n, 2_100_000n]); // 5% binds under 10 USDC
  // a fresh reserve already covers its whole backup: the dashboard offers no "Raise caps"
  assert.equal(capsFor(p, p.maxPerRescue), null);
  assert.equal(capsFor(small, small.maxPerRescue), null);
  assert.equal(p.cooldownSecs, 30);
  assert.equal(p.maxFeeCap, 500_000n);
  assert.equal(p.priceToleranceBps, 50);
  assert.equal(p.maxPriceAgeSecs, 60);
  assert.equal(p.keeperAlarmMoveBps, 1000);
  assert.equal(p.shrinkOptIn, false);
  assert.equal(paramsProblem(p), null);
  const s = buildReserveParams({ ...base, side: "short", liqPx: 100, mark: 80, shrink: true });
  assert.equal(s.side, SIDE_SHORT);
  assert.equal(s.shrinkOptIn, true);
  assert.equal(paramsProblem(s), null);
});

test("the app defaults sit inside ReserveParams::validate", () => {
  assert.ok(APP_DEFAULTS.priceToleranceBps <= LIMITS.maxPriceToleranceBps);
  assert.ok(APP_DEFAULTS.maxPriceAgeSecs >= LIMITS.minPriceAgeSecs);
  assert.ok(APP_DEFAULTS.maxPriceAgeSecs <= LIMITS.maxPriceAgeSecs);
  assert.ok(APP_DEFAULTS.cooldownSecs >= LIMITS.minCooldownSecs);
  assert.ok(toBaseUnits(APP_DEFAULTS.maxFeeUsdc) <= LIMITS.maxFeeCap);
  assert.ok(APP_DEFAULTS.keeperAlarmMoveBps <= LIMITS.maxKeeperAlarmMoveBps);
});

test("paramsProblem mirrors each validate rule", () => {
  const ok = buildReserveParams(base);
  const cases: [Partial<typeof ok>, RegExp][] = [
    [{ side: 2 }, /side/],
    [{ alarmPriceE8: 0n }, /alarm/],
    [{ priceToleranceBps: 201 }, /tolerance/],
    [{ maxPriceAgeSecs: 4 }, /age/],
    [{ maxPriceAgeSecs: 121 }, /age/],
    [{ maxPerRescue: 0n }, /per-rescue/],
    [{ maxPerHour: ok.maxPerRescue - 1n }, /per-rescue/],
    [{ cooldownSecs: 9 }, /cooldown/],
    [{ maxFeeCap: 2_000_001n }, /fee/],
    [{ keeperAlarmMoveBps: 2001 }, /keeper alarm/],
    [{ keeper: PublicKey.default }, /default key/],
  ];
  for (const [patch, re] of cases) assert.match(paramsProblem({ ...ok, ...patch }) ?? "", re, String(re));
  // the edges themselves pass
  const edge = { ...ok, priceToleranceBps: 200, maxPriceAgeSecs: 120, cooldownSecs: 10, maxFeeCap: 2_000_000n };
  assert.equal(paramsProblem({ ...edge, keeperAlarmMoveBps: 2000 }), null);
});

test("buildReserveParams refuses inputs the program or the alarm math would get wrong", () => {
  assert.throws(() => buildReserveParams({ ...base, amountUsdc: 0 }), /deposit/);
  assert.throws(() => buildReserveParams({ ...base, amountUsdc: 0.0000001 }), /deposit/);
  assert.throws(() => buildReserveParams({ ...base, liqPx: 0 }), /liquidation/);
  assert.throws(() => buildReserveParams({ ...base, mark: NaN }), /mark/);
  assert.throws(() => buildReserveParams({ ...base, liqPx: 90 }), /below the mark/);
  assert.throws(() => buildReserveParams({ ...base, side: "short" }), /above the mark/);
  assert.throws(() => buildReserveParams({ ...base, coin: "DOGE" }), /no price feed for DOGE/);
  assert.throws(() => buildReserveParams({ ...base, keeper: PublicKey.default }), /default key/);
});

test("fundsProblem names a missing USDC account, a short balance and missing rent", () => {
  const ok = { usdcUnits: 50_000_000n, neededUnits: 50_000_000n, lamports: 1e7, rentLamports: 5e6, devnet: false };
  assert.equal(fundsProblem(ok), null);
  assert.match(fundsProblem({ ...ok, usdcUnits: null }) ?? "", /no USDC account/);
  assert.match(fundsProblem({ ...ok, usdcUnits: null, devnet: true }) ?? "", /faucet\.circle\.com/);
  assert.match(fundsProblem({ ...ok, usdcUnits: 49_999_999n }) ?? "", /holds 49\.999999 USDC; the deposit needs 50/);
  assert.match(fundsProblem({ ...ok, lamports: 1 }) ?? "", /SOL for the reserve's rent/);
});

test("explainError names Talos program errors and wallet rejections", () => {
  const hex = ERR.Paused.toString(16);
  assert.match(explainError(new Error(`... custom program error: 0x${hex}`)), /Paused \(6004\)/);
  assert.match(
    explainError(new Error('transaction failed: {"InstructionError":[1,{"Custom":6008}]}')),
    /InsufficientReserve/,
  );
  assert.equal(explainError(new Error("User rejected the request.")), "The wallet did not sign.");
  assert.match(
    explainError(new Error("Signature 2ie7… has expired: block height exceeded.")),
    /expired before it landed; nothing moved/,
  );
  assert.equal(explainError("boom"), "boom");
  // a program error wins over a word like "denied" elsewhere in the log
  assert.match(explainError(new Error("access denied ... custom program error: 0x1772")), /NotKeeper \(6002\)/);
});

test("alarmCrossed, previewAlarm and alarmSafer", () => {
  assert.equal(alarmCrossed("long", 80, 7_900_000_000n), false);
  assert.equal(alarmCrossed("long", 79, 7_900_000_000n), true);
  assert.equal(alarmCrossed("short", 80, 8_100_000_000n), false);
  assert.equal(alarmCrossed("short", 81, 8_100_000_000n), true);
  const p = previewAlarm({ coin: "SOL", side: "long", liqPx: 60.8, mark: 80 });
  assert.equal(p.alarmPrice, Number(defaultAlarmPriceE8("SOL", "long", 60.8)) / 1e8);
  assert.equal(p.alarmCrossed, false);
  assert.equal(previewAlarm({ coin: "SOL", side: "long", liqPx: 79.5, mark: 80 }).alarmCrossed, true);
  // a top-up only moves the alarm toward the mark: a long's up, a short's down
  assert.equal(alarmSafer(SIDE_LONG, 100n, 101n), true);
  assert.equal(alarmSafer(SIDE_LONG, 100n, 99n), false);
  assert.equal(alarmSafer(SIDE_LONG, 100n, 100n), false);
  assert.equal(alarmSafer(SIDE_SHORT, 100n, 99n), true);
  assert.equal(alarmSafer(SIDE_SHORT, 100n, 101n), false);
});

test("parseConfig reads the keeper's GET /config and refuses a bad answer", () => {
  const raw = {
    keeper: keeper.toBase58(),
    programId: PROGRAM_ID.toBase58(),
    cluster: "devnet",
    testnetHl: true,
    markets: [
      { coin: "sol", pythFeedId: PYTH_FEEDS.SOL },
      { coin: "BTC", pythFeedId: "0x" + PYTH_FEEDS.BTC },
    ],
  };
  const c = parseConfig(raw);
  assert.equal(c.cluster, "devnet");
  assert.equal(c.testnetHl, true);
  assert.equal(marketFor(c, "Sol").pythFeedId, PYTH_FEEDS.SOL);
  assert.throws(() => marketFor(c, "ETH"), /does not watch ETH; it watches SOL, BTC/);
  assert.equal(coinForFeed(c, Buffer.from(PYTH_FEEDS.BTC, "hex")), "BTC");
  assert.equal(coinForFeed(c, Buffer.from(PYTH_FEEDS.ETH, "hex")), null);
  assert.throws(() => parseConfig({ ...raw, cluster: "testnet" }), /cluster/);
  assert.throws(() => parseConfig({ ...raw, keeper: "" }), /keeper/);
  assert.throws(() => parseConfig({ ...raw, keeper: "not-a-key" }), /keeper is not a Solana public key/);
  assert.throws(() => parseConfig({ ...raw, programId: "0OIl" }), /programId is not a Solana public key/);
  const evil = Keypair.generate().publicKey.toBase58();
  assert.throws(() => parseConfig({ ...raw, programId: evil }), /not the Talos program/);
  assert.throws(
    () => parseConfig({ ...raw, markets: [{ coin: "SOL", pythFeedId: PYTH_FEEDS.BTC }] }),
    /SOL feed .* is not Pyth's/,
  );
  assert.throws(() => parseConfig({ ...raw, markets: [{ coin: "DOGE", pythFeedId: PYTH_FEEDS.SOL }] }), /DOGE/);
  assert.equal(c.markets[1].pythFeedId, PYTH_FEEDS.BTC); // the 0x prefix is normalised to the SDK's own id
  assert.throws(() => parseConfig({ ...raw, markets: [{ coin: "SOL" }] }), /market/);
  assert.throws(() => parseConfig(null), /keeper/);
});

test("rpcFor picks the cluster's public RPC unless overridden", () => {
  assert.equal(rpcFor("devnet"), "https://api.devnet.solana.com");
  assert.equal(rpcFor("mainnet"), "https://api.mainnet-beta.solana.com");
  assert.equal(rpcFor("devnet", { devnet: "https://rpc.example" }), "https://rpc.example");
  assert.equal(rpcFor("mainnet", { devnet: "https://rpc.example" }), "https://api.mainnet-beta.solana.com");
  assert.equal(rpcFor("mainnet", { mainnet: "https://m.example", devnet: undefined }), "https://m.example");
});
