// Lane mechanics: one position through one "lane" on a 1-second price path. Shared by the Oct 10 replay (sim/lanes.ts)
// and the address check (replay.ts). Pure, no I/O, so the web app bundles it.
//   none       : the position's own margin only
//   static     : extra margin parked on the venue from the start (the caller passes it in `m`)
//   rescueOnly : the reserve is sent at the alarm and lands LAND_SECS later
//   talos      : rescueOnly, then an opt-in 25% shrink (B-25) if the alarm fires again with the reserve spent,
//                at most once a minute
// Liquidation is checked on each second's adverse extreme; the keeper only sees closes.
import { EwmaVol, TAU_FAST_SECS, decide, type Side } from "./alarm.js";

export type Lane = "none" | "static" | "rescueOnly" | "talos";
export const LANES: Lane[] = ["none", "static", "rescueOnly", "talos"];

export const RESERVE_X = 2; // reserve, in multiples of the position's margin
// Fast CCTP p90 plus about 2 s to post the Pyth price, rounded up, plus 1 s of slack: 12 s.
export const LAND_SECS = 1 + Math.ceil(TAU_FAST_SECS + 2);
export const WARMUP_SECS = 3600; // EWMA warm-up on the preceding hour where the path has it
// Base taker fee, tier 0: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees
export const TAKER = 0.00045;
export const SLIP = 0.0005; // assumed market-order slippage on a shrink
// Iris fast fee quote, Solana -> HyperCore (docs/cctp.md, 2026-11-26): 1 bp plus 0.247972 USDC forwarder fee, rounded up.
// https://developers.circle.com/cctp/concepts/fees
export const CCTP_FAST_FEE = 1e-4;
export const FORWARD_FEE_USDC = 0.25;
export const SHRINK_FRACTION = 0.25;
export const SHRINK_COOLDOWN_SECS = 60;
// Maintenance rates of the Oct 10 replay's coins, 1 / (2 x max leverage): https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining
export const MAINT: Record<string, number> = { BTC: 0.0125, ETH: 0.02, SOL: 0.025 };

/** Per-second low, high and close; index = seconds from the path's start. */
export interface Path {
  lo: number[];
  hi: number[];
  cl: number[];
}

/** `q` is signed size (negative = short), `m` the margin on the venue at entry price `P0`, `reserve` the backup. */
export interface Position {
  side: Side;
  coin: string;
  mm: number; // maintenance margin rate
  P0: number;
  q: number;
  m: number;
  reserve: number;
}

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

/** Runs `pos` through `lane` for seconds [from, to) of `path`, after warming the EWMA on the hour before `from`. */
export function runPosition(lane: Lane, path: Path, from: number, to: number, pos: Position, record = false) {
  const { side, coin, mm, P0 } = pos;
  const s = side === "long" ? 1 : -1;
  let { q, m, reserve } = pos;
  const q0 = q;
  const rescuing = lane === "talos" || lane === "rescueOnly";
  let landAt = -1;
  let pending = 0;
  let lastShrink = -Infinity;
  let rescues = 0;
  let shrinks = 0;
  const events: LaneEvent[] = [];
  const log = (t: number, kind: LaneEventKind) => record && events.push({ t, kind });
  const vol = new EwmaVol();
  for (let w = Math.max(0, from - WARMUP_SECS); w < from; w++) vol.update(path.cl[w], w * 1000);
  for (let t = from; t < Math.min(path.cl.length, to); t++) {
    if (landAt >= 0 && t >= landAt) {
      m += pending;
      pending = 0;
      landAt = -1;
      log(t, "rescue_landed");
    }
    const px = s > 0 ? path.lo[t] : path.hi[t];
    if (m + q * (px - P0) < Math.abs(q) * px * mm) {
      log(t, "liquidated");
      return { liquidated: true, liqT: t, rescues, shrinks, finalExposure: 0, events } satisfies LaneResult;
    }
    vol.update(path.cl[t], t * 1000);
    if (!rescuing) continue;
    // Liquidation price with the in-flight transfer counted, as the keeper does.
    const liqPx = (q * P0 - (m + pending)) / (q * (1 - s * mm));
    if (!decide({ side, mark: path.cl[t], liqPx, sigma: vol.sigma, coin }).rescue) continue;
    if (reserve > 0 && landAt < 0) {
      pending = reserve * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC;
      reserve = 0;
      landAt = t + LAND_SECS;
      rescues++;
      log(t, "alarm_rescue_sent");
    } else if (lane === "talos" && reserve <= 0 && landAt < 0 && t - lastShrink >= SHRINK_COOLDOWN_SECS) {
      const P = path.cl[t];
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
