// Writes Pyth PriceUpdateV2 accounts straight into LiteSVM, for the suites that need a fresh price (rescue, sdk).
import { PublicKey } from "@solana/web3.js";
import type { Harness } from "./svm.js";

export const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
/** Pyth Solana receiver, owner of every PriceUpdateV2: https://docs.pyth.network/price-feeds/contract-addresses/solana */
export const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/** sha256("account:PriceUpdateV2")[..8], as in programs/talos/src/pyth.rs. */
export const PRICE_UPDATE_V2_DISC = [34, 241, 35, 99, 157, 126, 244, 205];
const E8 = (x: number) => BigInt(Math.round(x * 1e8));

/** Writes a Pyth PriceUpdateV2 (layout in programs/talos/src/pyth.rs) with exponent -8. */
export function setPrice(
  h: Harness,
  addr: PublicKey,
  o: { price: number; publishTime?: bigint; feed?: string; full?: boolean; owner?: PublicKey; disc?: number[] },
) {
  const full = o.full ?? true;
  const t = o.publishTime ?? h.now();
  const d = Buffer.alloc(8 + 32 + (full ? 1 : 2) + 84 + 8);
  let p = 0;
  Buffer.from(o.disc ?? PRICE_UPDATE_V2_DISC).copy(d, p);
  p += 8 + 32; // write authority
  d.set(full ? [1] : [0, 3], p); // Full, or Partial { num_signatures: 3 }
  p += full ? 1 : 2;
  Buffer.from(o.feed ?? SOL_FEED, "hex").copy(d, p);
  p += 32;
  p = d.writeBigInt64LE(E8(o.price), p);
  p = d.writeBigUInt64LE(1_000_000n, p); // conf
  p = d.writeInt32LE(-8, p);
  p = d.writeBigInt64LE(t, p);
  p = d.writeBigInt64LE(t - 1n, p); // prev_publish_time
  p = d.writeBigInt64LE(E8(o.price), p); // ema_price
  d.writeBigUInt64LE(1_000_000n, p); // ema_conf; posted_slot stays 0
  h.svm.setAccount(addr, {
    lamports: 2_000_000,
    data: d,
    owner: o.owner ?? PYTH_RECEIVER,
    executable: false,
    rentEpoch: 0,
  });
}
