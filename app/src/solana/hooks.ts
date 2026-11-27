// React hooks over chain.ts: the keeper's config, protect, the owner's reserves, withdraw and pause. Thin on purpose:
// the logic is in chain.ts and params.ts.
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { KEEPER_URL } from "../sandbox/keeper";
import {
  listReserves,
  pause,
  protect as protectTx,
  raiseCaps as raiseCapsTx,
  withdrawFrom,
  type ProtectOrder,
  type ProtectResult,
  type ReserveView,
} from "./chain";
import { parseConfig, type TalosConfig } from "./config";

// One /config request per page load, shared by every caller; a failed one is forgotten so the next caller retries.
let cached: Promise<TalosConfig> | null = null;
export function loadConfig(): Promise<TalosConfig> {
  cached ??= fetch(`${KEEPER_URL}/config`)
    .then((r) => {
      if (!r.ok) throw new Error(`the keeper answered ${r.status} for /config`);
      return r.json() as Promise<unknown>;
    })
    .then(parseConfig)
    .catch((e: unknown) => {
      cached = null;
      throw e;
    });
  return cached;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The keeper's config (null until loaded), or the error that stopped it loading. */
export function useTalosConfig(): { config: TalosConfig | null; error: string | null } {
  const [state, setState] = useState<{ config: TalosConfig | null; error: string | null }>({
    config: null,
    error: null,
  });
  useEffect(() => {
    let live = true;
    loadConfig().then(
      (config) => live && setState({ config, error: null }),
      (e: unknown) => live && setState({ config: null, error: message(e) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

// The connected wallet as chain.ts's Signer, or a readable error.
function useSigner() {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const { config, error } = useTalosConfig();
  return useCallback(() => {
    if (!publicKey) throw new Error("Connect a Solana wallet first.");
    if (!config) throw new Error(error ?? "Still loading the keeper's settings; try again in a moment.");
    if (!signTransaction) throw new Error("This wallet cannot sign transactions; connect Phantom or Solflare.");
    return { conn: connection, w: { publicKey, signTransaction }, config };
  }, [connection, publicKey, signTransaction, config, error]);
}

export type ProtectArgs = ProtectOrder;

/** Creates (or tops up) the reserve for one position in one signed transaction. */
export function useProtect() {
  const signer = useSigner();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const protect = useCallback(
    async (o: ProtectArgs): Promise<ProtectResult> => {
      setPending(true);
      setError(null);
      try {
        const { conn, w, config } = signer();
        return await protectTx(conn, w, config, o);
      } catch (e) {
        setError(message(e));
        throw e;
      } finally {
        setPending(false);
      }
    },
    [signer],
  );
  return { protect, pending, error };
}

/** The reserves `owner` (default: the connected wallet) holds, loaded when both it and the config are ready. */
export function useReserves(owner?: PublicKey | string) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { config } = useTalosConfig();
  const who = owner === undefined ? publicKey?.toBase58() : typeof owner === "string" ? owner : owner.toBase58();
  const [state, setState] = useState<{ reserves: ReserveView[]; loading: boolean; error: string | null }>({
    reserves: [],
    loading: false,
    error: null,
  });
  // Each load takes a number; only the latest may write, so a slow answer for a previous owner never shows.
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++latest.current;
    if (!who || !config) {
      setState({ reserves: [], loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const reserves = await listReserves(connection, config, new PublicKey(who));
      if (n === latest.current) setState({ reserves, loading: false, error: null });
    } catch (e) {
      if (n === latest.current) setState((s) => ({ ...s, loading: false, error: message(e) }));
    }
  }, [connection, config, who]);
  useEffect(() => {
    // Load on mount and whenever the owner, cluster or config changes; refresh() is also returned for on-demand reloads.
    void refresh();
  }, [refresh]);
  return { ...state, refresh };
}

/** Owner-only actions on one reserve; each resolves to the confirmed signature. */
export function useOwnerActions() {
  const signer = useSigner();
  const withdraw = useCallback(
    (reserve: PublicKey | string, amountUsdc: number) => {
      const { conn, w, config } = signer();
      return withdrawFrom(conn, w, config, new PublicKey(reserve), amountUsdc);
    },
    [signer],
  );
  const setPaused = useCallback(
    (reserve: PublicKey | string, paused: boolean) => {
      const { conn, w, config } = signer();
      return pause(conn, w, config, new PublicKey(reserve), paused);
    },
    [signer],
  );
  const raiseCaps = useCallback(
    (reserve: PublicKey | string) => {
      const { conn, w, config } = signer();
      return raiseCapsTx(conn, w, config, new PublicKey(reserve));
    },
    [signer],
  );
  return { withdraw, setPaused, raiseCaps };
}
