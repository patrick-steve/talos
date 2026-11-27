// The Solana wallet button: opens the picker, then shows the short address with a way to disconnect.
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";

export const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function ConnectSolana() {
  const { publicKey, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  if (!publicKey)
    return (
      <button type="button" className="solana-button" disabled={connecting} onClick={() => setVisible(true)}>
        {connecting ? "Connecting…" : "Connect Solana wallet"}
      </button>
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
