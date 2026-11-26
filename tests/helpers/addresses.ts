// On-chain addresses the tests and fixture fetcher share. No litesvm import, so unit tests can use it on any OS.
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, USDC_MINT_DEVNET, USDC_MINT_MAINNET } from "../../sdk/src/program.js";
import { MESSAGE_TRANSMITTER_V2, TOKEN_MESSENGER_MINTER_V2 } from "../../sdk/src/cctp.js";

export { PROGRAM_ID };

export type Network = "mainnet" | "devnet";

/** Circle CCTP V2 Solana programs: same IDs on both networks, sourced in sdk/src/cctp.ts. */
export const TMM_V2 = TOKEN_MESSENGER_MINTER_V2;
export const MT_V2 = MESSAGE_TRANSMITTER_V2;
export const USDC_MINT: Record<Network, PublicKey> = { mainnet: USDC_MINT_MAINNET, devnet: USDC_MINT_DEVNET };
