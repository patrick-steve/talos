// The onboarding's and the dashboard's only line to the Solana wallet layer (app/src/solana, F-32). It re-exports what
// the pages use and adds useSolanaOwner, the connected wallet's public key, which /api/agent binds the agent to.
import { useWallet } from "@solana/wallet-adapter-react";

export {
  ConnectSolana,
  SolanaProvider,
  capsFor,
  mintFor,
  previewAlarm,
  useOwnerActions,
  useProtect,
  useReserves,
  useTalosConfig,
  type ReserveView,
  type ProtectArgs as ProtectInput,
  type ProtectResult,
  type TalosConfig,
} from "../solana/index.js";

/** The connected Solana wallet: its public key (base58) is the reserve's owner. */
export function useSolanaOwner(): { connected: boolean; owner: string | null } {
  const { connected, publicKey } = useWallet();
  return { connected, owner: connected && publicKey ? publicKey.toBase58() : null };
}
