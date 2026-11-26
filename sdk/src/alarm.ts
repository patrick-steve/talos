// When to send the backup: the alarm distance, its on-chain alarm price, and the volatility estimate behind it.
// Rule (OR research synthesis, ideas/or-research/04-synthesis.md section 4, outside this repo):
//   fire when distance to liquidation < a = max(floor, Z * sigma_t * sqrt(tau + 1 s))
// sigma_t: EWMA of 1-second log returns, 5-minute half-life. tau: delivery lead time of the route in use,
// 8.4 s for fast CCTP (p90 of 110 measured fast transfers; about 28 s standard: ideas/margin-reserve-validation.md
// and analysis/cctp-latency, outside this repo; routes: https://developers.circle.com/cctp/cctp-finality-and-fees).
// Floors are fixed and stress-calibrated; they are never lowered in calm markets.

export type Side = "long" | "short";

export const FLOORS: Record<string, number> = { BTC: 0.01, ETH: 0.015, SOL: 0.014 };
export const FLOORS_STANDARD_ROUTE: Record<string, number> = { BTC: 0.016, ETH: 0.028, SOL: 0.025 };
export const DEFAULT_FLOOR = 0.02; // markets we haven't calibrated
export const Z = 20;
export const TAU_FAST_SECS = 8.4;
export const HALF_LIFE_SECS = 300;
const TAU_STANDARD_SECS = 30; // standard CCTP waits for finality, about 28 s measured (source above)
const WARM_SAMPLES = 60;
// decide() caps a long's signed alarm distance here (alarm at 100x liq): a storm alarm >= 1 must still fire.
const MAX_LONG_ALARM = 0.99;

function positive(name: string, x: number) {
  if (!(Number.isFinite(x) && x > 0)) throw new RangeError(`${name} must be finite and > 0, got ${x}`);
}

// A long alarm at distance >= 1 would be a negative price the owner could sign.
function inUnit(name: string, d: number) {
  if (!(Number.isFinite(d) && d >= 0 && d < 1)) throw new RangeError(`${name} must be in [0, 1), got ${d}`);
}

function nonNegative(name: string, d: number) {
  if (!(Number.isFinite(d) && d >= 0)) throw new RangeError(`${name} must be finite and >= 0, got ${d}`);
}

/** EWMA volatility of 1-second log returns. Feed it marks as they arrive; it resamples to 1 s. */
export class EwmaVol {
  private variance = 0;
  private lastPrice = 0;
  private lastSec = 0;
  private samples = 0;
  private readonly lambda: number;

  constructor(halfLifeSecs = HALF_LIFE_SECS, initialSigma = 0) {
    this.lambda = Math.pow(0.5, 1 / halfLifeSecs);
    this.variance = initialSigma * initialSigma;
  }

  /** Bad or same-second marks are skipped rather than thrown: this is fed raw from the venue. */
  update(price: number, tMs: number) {
    const sec = Math.floor(tMs / 1000);
    if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(tMs)) return;
    if (this.lastPrice === 0) {
      this.lastPrice = price;
      this.lastSec = sec;
      return;
    }
    if (sec <= this.lastSec) return;
    const gap = sec - this.lastSec;
    const r = Math.log(price / this.lastPrice);
    // A gap of n seconds: decay n times, and treat the return's variance as spread over n seconds.
    const decay = Math.pow(this.lambda, gap);
    this.variance = decay * this.variance + ((1 - decay) * (r * r)) / gap;
    this.lastPrice = price;
    this.lastSec = sec;
    this.samples++;
  }

  /** sigma per sqrt(second). */
  get sigma() {
    return Math.sqrt(this.variance);
  }

  get warm() {
    return this.samples >= WARM_SAMPLES;
  }
}

export function floorFor(coin: string, standardRoute = false) {
  return (standardRoute ? FLOORS_STANDARD_ROUTE : FLOORS)[coin] ?? DEFAULT_FLOOR;
}

/** Alarm distance a (fraction of price). */
export function alarmDistance(sigma: number, floor: number, tauSecs = TAU_FAST_SECS, z = Z) {
  if (!(Number.isFinite(sigma) && sigma >= 0)) throw new RangeError(`sigma must be finite and >= 0, got ${sigma}`);
  inUnit("floor", floor);
  return Math.max(floor, z * sigma * Math.sqrt(tauSecs + 1));
}

/** Distance from mark to liquidation as a fraction of mark (positive = safe side). */
export function distanceToLiq(side: Side, mark: number, liqPx: number) {
  positive("mark", mark);
  positive("liqPx", liqPx);
  return side === "long" ? (mark - liqPx) / mark : (liqPx - mark) / mark;
}

/** The price at which distanceToLiq equals `distance`. This is what goes on-chain as the alarm. */
export function alarmPriceFromLiq(side: Side, liqPx: number, distance: number) {
  positive("liqPx", liqPx);
  if (side === "long") inUnit("distance", distance);
  else nonNegative("distance", distance);
  return side === "long" ? liqPx / (1 - distance) : liqPx / (1 + distance);
}

/**
 * Reserve sizing advice: k = leverage * (q99 adverse move over the hold + maintenance rate) - 1,
 * in multiples of the position's margin.
 */
export function reserveMultiple(leverage: number, q99Move: number, maintenanceRate: number) {
  return Math.max(0, leverage * (q99Move + maintenanceRate) - 1);
}

export interface Decision {
  rescue: boolean;
  distance: number;
  alarm: number;
  alarmPrice: number;
}

export function decide(o: {
  side: Side;
  mark: number;
  liqPx: number;
  sigma: number;
  coin: string;
  standardRoute?: boolean;
}): Decision {
  const floor = floorFor(o.coin, o.standardRoute);
  const a = alarmDistance(o.sigma, floor, o.standardRoute ? TAU_STANDARD_SECS : TAU_FAST_SECS);
  const d = distanceToLiq(o.side, o.mark, o.liqPx);
  const signed = o.side === "long" ? Math.min(a, MAX_LONG_ALARM) : a;
  return { rescue: d < a, distance: d, alarm: a, alarmPrice: alarmPriceFromLiq(o.side, o.liqPx, signed) };
}
