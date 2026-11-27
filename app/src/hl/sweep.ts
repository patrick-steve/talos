// Bring USDC back to Solana after a position closes (docs/sweep.md): read what Hyperliquid lets the trader withdraw,
// then have the trader's own wallet sign `sendToEvmWithData` to Solana (domain 5) into their USDC token account, with
// the createATA hook. User-signed on purpose: Talos's agent key can trade and add margin but cannot withdraw.
import "../solana/buffer.js";
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import type { PublicKey } from "@solana/web3.js";
import { sweepActionParams } from "../../../sdk/src/sweep-action.js";
import type { EvmWallet } from "./venue.js";

/** The perps balance Hyperliquid would let this address withdraw now, in USDC (clearinghouseState.withdrawable). */
export async function withdrawable(hlUser: `0x${string}`, testnet: boolean): Promise<number> {
  const info = new InfoClient({ transport: new HttpTransport({ isTestnet: testnet }) });
  return Number((await info.clearinghouseState({ user: hlUser })).withdrawable);
}

/** Signs and sends the sweep with the trader's wallet; resolves once Hyperliquid accepts it. As with approveTalos, no
 *  signatureChainId is set, so the library signs for the wallet's current chain. Returns the destination account. */
export async function sweepToSolana(
  wallet: EvmWallet,
  o: { owner: PublicKey; amount: string; mint: PublicKey },
  testnet: boolean,
): Promise<PublicKey> {
  const { recipientTokenAccount, ...action } = sweepActionParams({
    owner: o.owner,
    amountUsdc: o.amount,
    mint: o.mint,
  });
  const ex = new ExchangeClient({ transport: new HttpTransport({ isTestnet: testnet }), wallet });
  await ex.sendToEvmWithData(action);
  return recipientTokenAccount;
}
