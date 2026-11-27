// Pure pieces of the app's Solana side: USDC amounts, the reserve params `useProtect` signs, the program's own limits,
// and the plain-language errors for a wallet that cannot fund a reserve. No I/O, so tests/unit covers all of it.
import "./buffer.js";
import { alarmPriceFromLiq, floorFor, type Side } from "../../../sdk/src/alarm.js";
import { ERR, SIDE_LONG, SIDE_SHORT, coinFeed, type ReserveParams } from "../../../sdk/src/program.js";

/** USDC has 6 decimals: https://developers.circle.com/stablecoins/usdc-contract-addresses */
export const USDC_DECIMALS = 6;
const USDC_UNIT = 10 ** USDC_DECIMALS;
const E8 = 1e8; // the program stores prices as Pyth-style 1e-8 fixed point (docs/program.md)

/** Caps the app signs on a new reserve. The SDK's DEFAULTS, except the hourly cap (see docs/prd/F-32). */
export const APP_DEFAULTS = {
  priceToleranceBps: 50,
  maxPriceAgeSecs: 60,
  cooldownSecs: 30,
  maxFeeUsdc: 0.5,
  keeperAlarmMoveBps: 1000,
} as const;

/** `ReserveParams::validate` (programs/talos/src/state.rs, docs/program.md). */
export const LIMITS = {
  maxPriceToleranceBps: 200,
  minPriceAgeSecs: 5,
  maxPriceAgeSecs: 120,
  minCooldownSecs: 10,
  maxFeeCap: 2_000_000n,
  maxKeeperAlarmMoveBps: 2000,
} as const;

/** Account sizes for the rent check: the Reserve (docs/keeper.md, discovery) and an SPL token account. */
export const RESERVE_SPACE = 264;
export const TOKEN_ACCOUNT_SPACE = 165;

/** USDC (a decimal number) to base units, rounded to the nearest unit. Throws on anything not finite and >= 0. */
export function toBaseUnits(usdc: number): bigint {
  if (!(Number.isFinite(usdc) && usdc >= 0)) throw new RangeError(`USDC amount must be finite and >= 0, got ${usdc}`);
  const units = Math.round(usdc * USDC_UNIT);
  if (!Number.isSafeInteger(units)) throw new RangeError(`USDC amount too large: ${usdc}`);
  return BigInt(units);
}

export const fromBaseUnits = (units: bigint) => Number(units) / USDC_UNIT;

/** The first on-chain alarm: the price at the market's floor distance from liquidation (docs/alarm.md). */
export function defaultAlarmPriceE8(coin: string, side: Side, liqPx: number): bigint {
  return BigInt(Math.round(alarmPriceFromLiq(side, liqPx, floorFor(coin.toUpperCase())) * E8));
}

export interface ProtectInput {
  coin: string;
  side: Side;
  liqPx: number;
  mark: number;
  amountUsdc: number;
  shrink: boolean;
}

/** True when the mark is already past the alarm: the keeper would rescue as soon as the reserve exists. */
export function alarmCrossed(side: Side, mark: number, alarmPriceE8: bigint): boolean {
  const alarm = Number(alarmPriceE8) / E8;
  return side === "long" ? mark <= alarm : mark >= alarm;
}

/** What a protect would set, for the UI to show (and warn on a crossed alarm) before asking for a signature. */
export function previewAlarm(o: { coin: string; side: Side; liqPx: number; mark: number }) {
  const alarmPriceE8 = defaultAlarmPriceE8(o.coin, o.side, o.liqPx);
  return { alarmPrice: Number(alarmPriceE8) / E8, alarmCrossed: alarmCrossed(o.side, o.mark, alarmPriceE8) };
}

/**
 * Whether a top-up should move an existing reserve's alarm: only toward the mark (a long's up, a short's down), so
 * a deposit never makes a rescue later than the alarm the owner already signed. The keeper re-aims it after.
 */
export function alarmSafer(side: number, currentE8: bigint, nextE8: bigint): boolean {
  return side === SIDE_SHORT ? nextE8 < currentE8 : nextE8 > currentE8;
}

/**
 * Inputs to the params a new reserve is created with; the feed is the SDK's own for the coin (unknown coins throw).
 * Throws a readable error on input the program would refuse.
 */
export function buildReserveParams(o: ProtectInput & { keeper: ReserveParams["keeper"] }): ReserveParams {
  if (o.side !== "long" && o.side !== "short") throw new Error(`side must be long or short, got ${String(o.side)}`);
  if (!(Number.isFinite(o.liqPx) && o.liqPx > 0)) throw new Error("the liquidation price must be a positive number");
  if (!(Number.isFinite(o.mark) && o.mark > 0)) throw new Error("the mark price must be a positive number");
  // A long liquidates below the mark and a short above it; anything else is a misread position.
  if (o.side === "long" ? o.liqPx >= o.mark : o.liqPx <= o.mark)
    throw new Error(`a ${o.side}'s liquidation price must be ${o.side === "long" ? "below" : "above"} the mark`);
  const amount = toBaseUnits(o.amountUsdc);
  if (amount === 0n) throw new Error("deposit at least 0.000001 USDC");
  const maxFeeCap = toBaseUnits(APP_DEFAULTS.maxFeeUsdc);
  const params: ReserveParams = {
    keeper: o.keeper,
    pythFeedId: coinFeed(o.coin),
    side: o.side === "short" ? SIDE_SHORT : SIDE_LONG,
    alarmPriceE8: defaultAlarmPriceE8(o.coin, o.side, o.liqPx),
    priceToleranceBps: APP_DEFAULTS.priceToleranceBps,
    maxPriceAgeSecs: APP_DEFAULTS.maxPriceAgeSecs,
    // One lump rescue of the whole deposit, and an hourly cap of that plus its fee room (the program counts amount +
    // max_fee against it): the reserve can never send more than it holds anyway, and a stolen keeper key gets one
    // rescue's worth per hour, not two.
    ...fullBackupCaps(amount, maxFeeCap),
    cooldownSecs: APP_DEFAULTS.cooldownSecs,
    maxFeeCap,
    keeperAlarmMoveBps: APP_DEFAULTS.keeperAlarmMoveBps,
    shrinkOptIn: o.shrink,
  };
  const bad = paramsProblem(params);
  if (bad) throw new Error(`reserve params refused: ${bad}`);
  return params;
}

/** The program's fee ceiling per rescue: at most 5% of the amount (programs/talos/src/constants.rs). */
export const MAX_FEE_BPS_OF_AMOUNT = 500n;

/**
 * The caps that let one rescue send the whole backup (`vaultUnits`, B) and its fee in one hour: per-rescue B, per-hour
 * B + min(fee cap, ceil(5% of B)), since the program counts amount + max_fee against the hourly cap. Each is only
 * ever raised, never lowered. Null when both already cover it. A top-up otherwise keeps the first deposit's caps
 * (docs/prd/F-41).
 */
export function capsFor(
  p: Pick<ReserveParams, "maxPerRescue" | "maxPerHour" | "maxFeeCap">,
  vaultUnits: bigint,
): { maxPerRescue: bigint; maxPerHour: bigint } | null {
  const full = fullBackupCaps(vaultUnits, p.maxFeeCap);
  if (full.maxPerRescue <= p.maxPerRescue && full.maxPerHour <= p.maxPerHour) return null;
  const max = (a: bigint, b: bigint) => (a > b ? a : b);
  return { maxPerRescue: max(p.maxPerRescue, full.maxPerRescue), maxPerHour: max(p.maxPerHour, full.maxPerHour) };
}

/** Per-rescue B and per-hour B + min(fee cap, ceil(5% of B)): one rescue of the whole backup B and its fee fit. */
export function fullBackupCaps(units: bigint, maxFeeCap: bigint) {
  const pct = (units * MAX_FEE_BPS_OF_AMOUNT + 9_999n) / 10_000n; // ceil
  return { maxPerRescue: units, maxPerHour: units + (maxFeeCap < pct ? maxFeeCap : pct) };
}

/** The first rule of `ReserveParams::validate` these params break, or null when the program would accept them. */
export function paramsProblem(p: ReserveParams): string | null {
  if (p.side !== SIDE_LONG && p.side !== SIDE_SHORT) return "side";
  if (p.alarmPriceE8 <= 0n) return "alarm price must be > 0";
  if (p.priceToleranceBps > LIMITS.maxPriceToleranceBps) return "price tolerance over 200 bps";
  if (p.maxPriceAgeSecs < LIMITS.minPriceAgeSecs || p.maxPriceAgeSecs > LIMITS.maxPriceAgeSecs)
    return "price age outside 5..120 s";
  if (p.maxPerRescue <= 0n || p.maxPerRescue > p.maxPerHour) return "need 0 < per-rescue <= per-hour";
  if (p.cooldownSecs < LIMITS.minCooldownSecs) return "cooldown under 10 s";
  if (p.maxFeeCap > LIMITS.maxFeeCap) return "fee cap over 2 USDC";
  if (p.keeperAlarmMoveBps > LIMITS.maxKeeperAlarmMoveBps) return "keeper alarm move over 2000 bps";
  if (p.keeper.toBytes().every((b) => b === 0)) return "keeper is the default key";
  return null;
}

/**
 * Why this wallet cannot fund the reserve, or null if it can. `usdcUnits` is the owner's USDC token account balance,
 * null when the account does not exist; `lamports` and `rentLamports` cover the rent the new accounts need.
 */
export function fundsProblem(o: {
  usdcUnits: bigint | null;
  neededUnits: bigint;
  lamports: number;
  rentLamports: number;
  devnet: boolean;
}): string | null {
  const faucet = o.devnet ? " Devnet USDC: https://faucet.circle.com" : "";
  if (o.usdcUnits === null) return `This wallet has no USDC account yet. Send it USDC first.${faucet}`;
  if (o.usdcUnits < o.neededUnits)
    return `This wallet holds ${fromBaseUnits(o.usdcUnits)} USDC; the deposit needs ${fromBaseUnits(o.neededUnits)}.${faucet}`;
  if (o.lamports < o.rentLamports)
    return `This wallet needs about ${(o.rentLamports / 1e9).toFixed(4)} SOL for the reserve's rent and fees; it has ${o.lamports / 1e9}.`;
  return null;
}

/**
 * A wallet or RPC error in words: Talos program errors (Anchor's "custom program error: 0x1770" = 6000) get their
 * `ReserveError` name, then a rejected signature says so; anything else passes through.
 */
export function explainError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(msg);
  const code = hex ? parseInt(hex[1], 16) : Number(/"Custom":\s*(\d+)/.exec(msg)?.[1] ?? NaN);
  const name = Object.entries(ERR).find(([, c]) => c === code)?.[0];
  if (name) return `The Talos program refused it: ${name} (${code}).`;
  if (/block height exceeded|blockhash not found/i.test(msg))
    return "The transaction expired before it landed; nothing moved. Try again.";
  // Checked after the program codes, so a program log that happens to say "denied" keeps its real cause.
  return /reject|denied|declined/i.test(msg) ? "The wallet did not sign." : msg;
}
