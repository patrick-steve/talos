// The sweep's user-signed action, browser-safe: the `sendToEvmWithData` parameters and the createATA hook they carry.
// Split from sweep.ts (which needs node:crypto for the receive discriminator) so the web app can build the action;
// sweep.ts re-exports all of it. Layout: Circle's guide "Withdraw USDC from HyperCore to Solana"
// (https://developers.circle.com/cctp) and docs/sweep.md#hook.
import type { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { HOOK_MAGIC, SOLANA_DOMAIN, USDC_MINT_MAINNET } from "./cctp.js";

/** The part of the hook the trader signs: magic 24 | 0x01 (create ATA) | token-account owner 32. */
export const SWEEP_HOOK_LEN = 24 + 1 + 32;
const CREATE_ATA_FLAG = 1;

/** The createATA hook the trader signs; HyperCore prepends its own 60 bytes in the message. */
export function solanaAtaHook(owner: PublicKey): `0x${string}` {
  const b = Buffer.alloc(SWEEP_HOOK_LEN);
  b.write(HOOK_MAGIC, 0, "ascii");
  b[24] = CREATE_ATA_FLAG;
  owner.toBuffer().copy(b, 25);
  return `0x${b.toString("hex")}`;
}

/**
 * Parameters for the user-signed `sendToEvmWithData` action. The USDC lands in `owner`'s USDC ATA:
 * pass a wallet to withdraw, or the reserve PDA to refill the Talos vault.
 */
export function sweepActionParams(p: {
  owner: PublicKey;
  amountUsdc: number | string;
  fromSpot?: boolean;
  mint?: PublicKey;
}) {
  const ata = getAssociatedTokenAddressSync(p.mint ?? USDC_MINT_MAINNET, p.owner, true);
  return {
    token: "USDC",
    amount: String(p.amountUsdc),
    sourceDex: p.fromSpot ? "spot" : "",
    destinationRecipient: ata.toBase58(),
    addressEncoding: "base58" as const,
    destinationChainId: SOLANA_DOMAIN,
    gasLimit: 200_000,
    data: solanaAtaHook(p.owner),
    recipientTokenAccount: ata,
  };
}
