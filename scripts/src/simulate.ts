// Simulates an already-signed legacy transaction without tripping over its blockhash.
// The public RPC often answers BlockhashNotFound for a blockhash it just handed out (a lagging node), so the RPC is
// asked to swap in its own; that requires sigVerify off (https://solana.com/docs/rpc/http/simulatetransaction).
// web3.js 1.x only takes a config for a VersionedTransaction, hence the conversion. The signed tx itself is untouched.
import { type Connection, type Transaction, VersionedTransaction } from "@solana/web3.js";

export function simulateSigned(conn: Pick<Connection, "simulateTransaction">, tx: Transaction) {
  const vtx = VersionedTransaction.deserialize(tx.serialize());
  return conn.simulateTransaction(vtx, { replaceRecentBlockhash: true, sigVerify: false });
}
