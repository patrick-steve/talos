// On-chain addresses the tests and fixture fetcher share. No litesvm import, so unit tests can use it on any OS.
import { PublicKey } from "@solana/web3.js";

export type Network = "mainnet" | "devnet";

/** Circle CCTP V2 Solana programs (same IDs on both networks): https://developers.circle.com/cctp/solana-programs */
export const TMM_V2 = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
export const MT_V2 = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
/** Circle USDC mints: https://developers.circle.com/stablecoins/usdc-contract-addresses */
export const USDC_MINT: Record<Network, PublicKey> = {
  mainnet: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  devnet: new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
};
export const PROGRAM_ID = new PublicKey("G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY");
