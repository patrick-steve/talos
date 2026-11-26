// B-40: one position through one "lane", with the SAME capital in every lane (3 x initial margin m0):
//   none       : 1 m0 on the venue, 2 m0 idle in the wallet (never used)
//   static     : 3 m0 parked on the venue from the start (same money, but locked on the venue)
//   rescueOnly : 1 m0 on the venue, 2 m0 in the Talos reserve, all sent at the alarm, landing LAND_SECS later
//   talos      : rescueOnly, then an opt-in 25% shrink (B-25) if the alarm fires again with the reserve spent,
//                at most once a minute
// Liquidation is checked on each second's adverse extreme; the keeper only sees closes. Pure: no I/O.
import { EwmaVol, TAU_FAST_SECS, decide, type Side } from "../sdk/src/alarm.js";
import { MAINT, type Klines } from "./klines.js";

export type Lane = "none" | "static" | "rescueOnly" | "talos";
export const LANES: Lane[] = ["none", "static", "rescueOnly", "talos"];

export const RESERVE_X = 2; // reserve, in multiples of the initial margin
export const NOTIONAL = 1000; // USDC per position
// Fast CCTP p90 plus about 2 s to post the Pyth price, plus the second the alarm is seen in: 12 s.
export const LAND_SECS = 1 + Math.ceil(TAU_FAST_SECS + 2);
// Base taker fee, tier 0: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees
export const TAKER = 0.00045;
export const SLIP = 0.0005; // assumed market-order slippage on a shrink
// Iris fast fee quote, Solana -> HyperCore (docs/cctp.md): 1 bp plus ~0.248 USDC forwarder fee, rounded up.
// https://developers.circle.com/cctp/concepts/fees
export const CCTP_FAST_FEE = 1e-4;
export const FORWARD_FEE_USDC = 0.25;
export const HORIZON_SECS = 6 * 3600; // held to the end of the data
export const WARMUP_SECS = 3600; // EWMA warm-up on the preceding hour where we have it
export const SHRINK_FRACTION = 0.25;
export const SHRINK_COOLDOWN_SECS = 60;

export type LaneEventKind = "alarm_rescue_sent" | "rescue_landed" | "shrink_25" | "liquidated";
export interface LaneEvent {
  t: number;
  kind: LaneEventKind;
}
export interface LaneResult {
  liquidated: boolean;
  liqT: number | null;
  rescues: number;
  shrinks: number;
  finalExposure: number; // remaining size / opening size
  events: LaneEvent[];
}

/** Runs a $1,000 position opened at second `e` of `d` through `lane`; `record` keeps the event log. */
export function runLane(lane: Lane, d: Klines, e: number, side: Side, lev: number, coin: string, record = false) {
  const s = side === "long" ? 1 : -1;
  const mm = MAINT[coin];
  const P0 = d.cl[e];
  const m0 = NOTIONAL / lev;
  let q = (s * NOTIONAL) / P0;
  const q0 = q;
  const rescuing = lane === "talos" || lane === "rescueOnly";
  let m = lane === "static" ? m0 * (1 + RESERVE_X) : m0;
  let reserve = rescuing ? m0 * RESERVE_X : 0;
  let landAt = -1;
  let pending = 0;
  let lastShrink = -Infinity;
  let rescues = 0;
  let shrinks = 0;
  const events: LaneEvent[] = [];
  const log = (t: number, kind: LaneEventKind) => record && events.push({ t, kind });
  const vol = new EwmaVol();
  for (let w = Math.max(0, e - WARMUP_SECS); w < e; w++) vol.update(d.cl[w], w * 1000);
  for (let t = e; t < Math.min(d.cl.length, e + HORIZON_SECS); t++) {
    if (landAt >= 0 && t >= landAt) {
      m += pending;
      pending = 0;
      landAt = -1;
      log(t, "rescue_landed");
    }
    const px = s > 0 ? d.lo[t] : d.hi[t];
    if (m + q * (px - P0) < Math.abs(q) * px * mm) {
      log(t, "liquidated");
      return { liquidated: true, liqT: t, rescues, shrinks, finalExposure: 0, events } satisfies LaneResult;
    }
    vol.update(d.cl[t], t * 1000);
    if (!rescuing) continue;
    // Liquidation price with the in-flight transfer counted, as the keeper does.
    const liqPx = (q * P0 - (m + pending)) / (q * (1 - s * mm));
    if (!decide({ side, mark: d.cl[t], liqPx, sigma: vol.sigma, coin }).rescue) continue;
    if (reserve > 0 && landAt < 0) {
      pending = reserve * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC;
      reserve = 0;
      landAt = t + LAND_SECS;
      rescues++;
      log(t, "alarm_rescue_sent");
    } else if (lane === "talos" && reserve <= 0 && landAt < 0 && t - lastShrink >= SHRINK_COOLDOWN_SECS) {
      const P = d.cl[t];
      const qc = SHRINK_FRACTION * q;
      const Px = P * (1 - s * SLIP);
      m += qc * (Px - P0) - TAKER * Math.abs(qc) * P; // realize the closed part, pay costs
      q -= qc;
      lastShrink = t;
      shrinks++;
      log(t, "shrink_25");
    }
  }
  return { liquidated: false, liqT: null, rescues, shrinks, finalExposure: q / q0, events } satisfies LaneResult;
}
