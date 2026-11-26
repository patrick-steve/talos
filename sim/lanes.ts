// B-40: one $1,000 position through one lane, with the SAME capital in every lane (3 x initial margin m0):
//   none       : 1 m0 on the venue, 2 m0 idle in the wallet (never used)
//   static     : 3 m0 parked on the venue from the start (same money, but locked on the venue)
//   rescueOnly : 1 m0 on the venue, 2 m0 in the Talos reserve, all sent at the alarm, landing LAND_SECS later
//   talos      : rescueOnly, then the opt-in 25% shrink, at most once a minute
// The mechanics live in sdk/src/lanes.ts, shared with the address check. Pure: no I/O.
import type { Side } from "../sdk/src/alarm.js";
import { RESERVE_X, runPosition, type Lane } from "../sdk/src/lanes.js";
import { HOLD_SECS, MAINT, type Klines } from "./klines.js";

export * from "../sdk/src/lanes.js";

export const NOTIONAL = 1000; // USDC per position

/** Runs a $1,000 position opened at second `e` of `d` through `lane`; `record` keeps the event log. */
export function runLane(lane: Lane, d: Klines, e: number, side: Side, lev: number, coin: string, record = false) {
  const P0 = d.cl[e];
  const m0 = NOTIONAL / lev;
  const rescuing = lane === "talos" || lane === "rescueOnly";
  const pos = {
    side,
    coin,
    mm: MAINT[coin],
    P0,
    q: ((side === "long" ? 1 : -1) * NOTIONAL) / P0,
    m: lane === "static" ? m0 * (1 + RESERVE_X) : m0,
    reserve: rescuing ? m0 * RESERVE_X : 0,
  };
  return runPosition(lane, d, e, e + HOLD_SECS, pos, record);
}
