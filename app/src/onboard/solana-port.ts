// The onboarding's only line to the Solana wallet layer, which F-32 builds in app/src/solana/. Until F-32 merges this
// file stands in for it with the same names and shapes (useTalosConfig, useProtect, SolanaProvider, ConnectSolana):
// no wallet connects and protect() refuses. At merge this file alone changes: it re-exports those from
// app/src/solana/index.ts, and useSolanaOwner (which F-32 does not export) reads wallet-adapter's
// useWallet().publicKey?.toBase58(). The onboarding uses neither useReserves nor useOwnerActions.
import { createElement, Fragment, useEffect, useState, type ReactNode } from "react";
import { getConfig, plainError, type TalosConfig } from "../hl/index.js";
import { KEEPER_URL } from "../sandbox/keeper.js";

/** F-32 ProtectArgs: what the program needs to open a reserve for one position. */
export interface ProtectInput {
  coin: string;
  side: "long" | "short";
  hlUser: `0x${string}`;
  liqPx: number;
  mark: number;
  amountUsdc: number;
  shrink: boolean;
}

export interface ProtectResult {
  sig: string; // the Solana transaction
  reserve: string; // the reserve account's address
}

export interface Protect {
  protect: (p: ProtectInput) => Promise<ProtectResult>;
  pending: boolean;
  error: string | null;
}

const NOT_YET = "Coming soon: Solana wallet connect.";

export function SolanaProvider({ children }: { children: ReactNode }): ReactNode {
  return children;
}

/** The Solana connect button. The stand-in shows it disabled, with the reason. */
export function ConnectSolana(): ReactNode {
  return createElement(
    Fragment,
    null,
    createElement(
      "button",
      { type: "button", className: "tm-btn ob-primary", disabled: true },
      "Connect Solana wallet",
    ),
    createElement("p", { className: "ob-muted" }, NOT_YET),
  );
}

/** The connected Solana wallet: its public key (base58) is the reserve's owner, which /api/agent binds the agent to. */
export function useSolanaOwner(): { connected: boolean; owner: string | null } {
  return { connected: false, owner: null };
}

/** The keeper's /config. */
export function useTalosConfig(): { config: TalosConfig | null; error: string | null } {
  const [state, setState] = useState<{ config: TalosConfig | null; error: string | null }>({
    config: null,
    error: null,
  });
  useEffect(() => {
    let live = true;
    getConfig(KEEPER_URL).then(
      (config) => live && setState({ config, error: null }),
      (e: unknown) => live && setState({ config: null, error: plainError(e) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export function useProtect(): Protect {
  return {
    protect: () => Promise.reject(new Error(NOT_YET)),
    pending: false,
    error: null,
  };
}
