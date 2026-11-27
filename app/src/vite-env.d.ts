// The app's build-time settings (Vite injects VITE_* variables from the environment or .env).
interface ImportMetaEnv {
  /** The keeper's base URL for the sandbox page; defaults to the live server's /api. */
  readonly VITE_KEEPER_URL?: string;
  /** Solana RPC for the wallet side when the keeper's cluster (GET /config) is devnet; default the public one. */
  readonly VITE_SOLANA_RPC_DEVNET?: string;
  /** The same for mainnet; set it, since the public mainnet RPC rate-limits getProgramAccounts. */
  readonly VITE_SOLANA_RPC_MAINNET?: string;
}
