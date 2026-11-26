// On-chain addresses the tests and fixture fetcher share. No litesvm import, so unit tests can use it on any OS.
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, USDC_MINT_DEVNET, USDC_MINT_MAINNET } from "../../sdk/src/program.js";

export { PROGRAM_ID };

export type Network = "mainnet" | "devnet";

/** Circle CCTP V2 Solana programs (same IDs on both networks): https://developers.circle.com/cctp/solana-programs */
export const TMM_V2 = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
export const MT_V2 = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
export const USDC_MINT: Record<Network, PublicKey> = { mainnet: USDC_MINT_MAINNET, devnet: USDC_MINT_DEVNET };
