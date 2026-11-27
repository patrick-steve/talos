// The Solana wallet button: opens the picker, then shows the short address with a way to disconnect. If the wallet
// never answered the last connect, it says so and the button opens the picker again (SolanaProvider's timeout).
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { CONNECT_TIMEOUT_MESSAGE } from "../connect-timeout";
import { useConnectTimeout } from "./SolanaProvider";

export const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function ConnectSolana() {
  const { publicKey, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const { timedOut, clear } = useConnectTimeout();
  if (!publicKey)
    return (
      <span className="solana-connect">
        <button
          type="button"
          className="solana-button"
          disabled={connecting}
          onClick={() => {
            clear();
            setVisible(true);
          }}
        >
          {connecting ? "Connecting…" : timedOut ? "Try again" : "Connect Solana wallet"}
        </button>
        {timedOut && !connecting && (
          <span className="solana-error" role="alert">
            {CONNECT_TIMEOUT_MESSAGE} If you approved just now, press Try again.
          </span>
        )}
      </span>
    );
  const address = publicKey.toBase58();
  return (
    <span className="solana-connect">
      <span className="solana-address" title={address}>
        {shortAddress(address)}
      </span>
      <button type="button" className="solana-button" onClick={() => void disconnect()}>
        Disconnect
      </button>
    </span>
  );
}
