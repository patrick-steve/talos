// Finds the EVM wallets a trader has installed: EIP-6963 announcements (https://eips.ethereum.org/EIPS/eip-6963),
// one entry per wallet, with window.ethereum as the fallback for wallets that do not announce.

/** The EIP-1193 provider surface we use (https://eips.ethereum.org/EIPS/eip-1193). */
export interface Eip1193 {
  request(args: { method: string; params?: readonly unknown[] | object }): Promise<unknown>;
}

/** EIP-6963 EIP6963ProviderInfo. */
export interface WalletInfo {
  uuid: string;
  name: string;
  icon: string; // data URI
  rdns: string;
}

export interface Discovered {
  info: WalletInfo;
  provider: Eip1193;
}

/** The window, narrowed to what discovery touches, so tests can pass an EventTarget. */
export interface DiscoveryTarget extends EventTarget {
  ethereum?: unknown;
}

const ANNOUNCE = "eip6963:announceProvider";
const REQUEST = "eip6963:requestProvider";

const isProvider = (p: unknown): p is Eip1193 =>
  typeof p === "object" && p !== null && typeof (p as Eip1193).request === "function";

/** Adds an announcement unless it is a wallet we already have. Wallets answer every request, and some announce
 *  twice; the same wallet keeps its uuid (one per page load) and its provider object. rdns is not used: two
 *  installs of one wallet (or a lookalike extension) may share it and are still two providers. */
export function addDiscovered(list: readonly Discovered[], d: Discovered): Discovered[] {
  const same = (x: Discovered) => x.provider === d.provider || x.info.uuid === d.info.uuid;
  return list.some(same) ? [...list] : [...list, d];
}

/** Names a legacy window.ethereum by the flags wallets set on it (Rabby and Phantom also set isMetaMask). */
export function injectedName(p: object): string {
  const f = p as Record<string, unknown>;
  if (f.isRabby) return "Rabby";
  if (f.isPhantom) return "Phantom";
  if (f.isMetaMask) return "MetaMask";
  return "Browser wallet";
}

/** Asks every wallet to announce itself and calls `onChange` with the list each time it grows, for as long as the
 *  page watches: a wallet that loads late still appears. When none has announced after `fallbackMs`, window.ethereum
 *  stands in, until a real announcement replaces it. `onChange([])` then means no EVM wallet is installed. Returns
 *  the unsubscribe. */
export function watchWallets(
  onChange: (wallets: Discovered[]) => void,
  target: DiscoveryTarget = window,
  fallbackMs = 400,
): () => void {
  let found: Discovered[] = [];
  const onAnnounce = (e: Event) => {
    const detail = (e as CustomEvent<Partial<Discovered>>).detail;
    const info = detail?.info;
    if (!info || typeof info.uuid !== "string" || typeof info.name !== "string" || !isProvider(detail.provider)) return;
    const next = addDiscovered(found, {
      info: { uuid: info.uuid, name: info.name, icon: info.icon ?? "", rdns: info.rdns ?? "" },
      provider: detail.provider,
    });
    if (next.length === found.length) return;
    found = next;
    onChange(found);
  };
  target.addEventListener(ANNOUNCE, onAnnounce);
  target.dispatchEvent(new Event(REQUEST));
  const timer = setTimeout(() => {
    if (found.length) return;
    const legacy = target.ethereum;
    onChange(
      isProvider(legacy)
        ? [{ info: { uuid: "injected", name: injectedName(legacy), icon: "", rdns: "" }, provider: legacy }]
        : [],
    );
  }, fallbackMs);
  return () => {
    clearTimeout(timer);
    target.removeEventListener(ANNOUNCE, onAnnounce);
  };
}

/** Only a data:image/ URI is drawn: EIP-6963 says icons are data URIs, and anything else would load from the web. */
export const safeIcon = (icon: string) => (icon.startsWith("data:image/") ? icon : null);
