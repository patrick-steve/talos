// Keeper-wide state per HyperCore address, shared by every Rescuer: since F-30 one address can back several reserves
// (a SOL and a BTC position crashing together), so credits and the testnet lifetime cap are per address, not reserve.
import type { LedgerRow } from "./hl.js";

/** A claim outlives any credit watch that could still see its row (CREDIT_TIMEOUT_MS plus the lookback, with room). */
export const CLAIM_TTL_MS = 10 * 60_000;

const rowKey = (r: LedgerRow) => r.hash ?? `${r.time}:${r.type}:${r.usdc}`;

export class AccountBook {
  private readonly claims = new Map<string, Map<string, number>>(); // hlUser -> row key -> row time
  private readonly totals = new Map<string, Map<string, bigint>>(); // hlUser -> reserve -> totalRescued

  /** Takes `row` for one rescue. False if another rescue on this address already took it. Synchronous, so two
   *  rescuers polling the same ledger can never both win the same row. */
  claim(hlUser: string, row: LedgerRow): boolean {
    const user = hlUser.toLowerCase();
    const mine = this.claims.get(user) ?? new Map<string, number>();
    this.claims.set(user, mine);
    for (const [k, t] of mine) if (t < row.time - CLAIM_TTL_MS) mine.delete(k);
    const key = rowKey(row);
    if (mine.has(key)) return false;
    mine.set(key, row.time);
    return true;
  }

  /** Records a reserve's lifetime total from a fresh read and returns the address's total across its reserves. Only
   *  reserves this keeper has read count. */
  noteRescued(hlUser: string, reserve: string, totalRescued: bigint): bigint {
    const user = hlUser.toLowerCase();
    const mine = this.totals.get(user) ?? new Map<string, bigint>();
    this.totals.set(user, mine);
    mine.set(reserve, totalRescued);
    let sum = 0n;
    for (const v of mine.values()) sum += v;
    return sum;
  }
}
