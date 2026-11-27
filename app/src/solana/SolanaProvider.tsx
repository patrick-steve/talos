// Wallet context for the app: connection to the keeper's cluster, the wallets the browser has (Phantom, Backpack,
// Solflare and any other Wallet Standard wallet register themselves, so no per-wallet adapters), and the picker modal.
// A connect the wallet never answers ends after CONNECT_TIMEOUT_MS (docs/prd/F-41): wallet-adapter's connect promise
// is internal and blocks any retry while it hangs, so the provider forgets the wallet and remounts fresh.
import "./buffer";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./solana.css";
import { startConnectTimer } from "../connect-timeout";
import { rpcFor } from "./config";
import { useTalosConfig } from "./hooks";

// Until /config answers, the hooks do nothing (they wait for it), so the endpoint before then is never queried.
const NO_WALLETS: [] = [];
const RPC_OVERRIDES = {
  devnet: import.meta.env.VITE_SOLANA_RPC_DEVNET,
  mainnet: import.meta.env.VITE_SOLANA_RPC_MAINNET,
};
// wallet-adapter's default key for the chosen wallet, named here so a timeout can forget it before remounting.
const WALLET_KEY = "walletName";

const ConnectTimeout = createContext<{ timedOut: boolean; clear: () => void }>({ timedOut: false, clear: () => {} });

/** Whether the last Solana connect timed out (ConnectSolana says so), and a way to clear it on retry. */
export const useConnectTimeout = () => useContext(ConnectTimeout);

// Starts the timer whenever wallet-adapter reports `connecting` (a picked wallet or an auto-connect after a reload).
function WatchConnect({ onTimeout }: { onTimeout: () => void }) {
  const { connecting } = useWallet();
  useEffect(() => (connecting ? startConnectTimer(onTimeout) : undefined), [connecting, onTimeout]);
  return null;
}

export function SolanaProvider({ children }: { children: ReactNode }) {
  const { config } = useTalosConfig();
  const endpoint = useMemo(() => rpcFor(config?.cluster ?? "devnet", RPC_OVERRIDES), [config]);
  const [epoch, setEpoch] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const onTimeout = useCallback(() => {
    try {
      localStorage.removeItem(WALLET_KEY); // or the remounted provider auto-connects into the same hang
    } catch {
      // storage blocked: nothing was stored either
    }
    setTimedOut(true);
    setEpoch((n) => n + 1);
  }, []);
  const clear = useCallback(() => setTimedOut(false), []);
  const timeout = useMemo(() => ({ timedOut, clear }), [timedOut, clear]);
  return (
    <ConnectTimeout.Provider value={timeout}>
      <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
        <WalletProvider key={epoch} wallets={NO_WALLETS} localStorageKey={WALLET_KEY} autoConnect>
          <WatchConnect onTimeout={onTimeout} />
          <WalletModalProvider>{children}</WalletModalProvider>
        </WalletProvider>
      </ConnectionProvider>
    </ConnectTimeout.Provider>
  );
}
