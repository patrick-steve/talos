// Wallet context for the app: connection to the keeper's cluster, the wallets the browser has (Phantom, Backpack,
// Solflare and any other Wallet Standard wallet register themselves, so no per-wallet adapters), and the picker modal.
import "./buffer";
import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./solana.css";
import { rpcFor } from "./config";
import { useTalosConfig } from "./hooks";

// Until /config answers, the hooks do nothing (they wait for it), so the endpoint before then is never queried.
const NO_WALLETS: [] = [];
const RPC_OVERRIDES = {
  devnet: import.meta.env.VITE_SOLANA_RPC_DEVNET,
  mainnet: import.meta.env.VITE_SOLANA_RPC_MAINNET,
};

export function SolanaProvider({ children }: { children: ReactNode }) {
  const { config } = useTalosConfig();
  const endpoint = useMemo(() => rpcFor(config?.cluster ?? "devnet", RPC_OVERRIDES), [config]);
  return (
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={NO_WALLETS} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
