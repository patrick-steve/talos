// How long a wallet connect may wait for the wallet to answer before the page gives up and lets the trader retry
// (docs/prd/F-41). A locked or closed Phantom never answers, and nothing else ends the wait. Plain timers, no React.

/** A wallet that has not answered in 45 s is not going to: long enough to unlock it and approve, short enough to retry. */
export const CONNECT_TIMEOUT_MS = 45_000;

export const CONNECT_TIMEOUT_MESSAGE = "Your wallet didn't answer. Open it, unlock it, and try again.";

/** Calls `onTimeout` once after `ms` unless the returned cancel runs first. */
export function startConnectTimer(onTimeout: () => void, ms = CONNECT_TIMEOUT_MS): () => void {
  const id = setTimeout(onTimeout, ms);
  return () => clearTimeout(id);
}

/** `p`, or a rejection with CONNECT_TIMEOUT_MESSAGE if it has not settled after `ms`. */
export function withConnectTimeout<T>(p: Promise<T>, ms = CONNECT_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = startConnectTimer(() => reject(new Error(CONNECT_TIMEOUT_MESSAGE)), ms);
    // The wallet's own error passes through untouched (plainError reads its EIP-1193 code).
    p.finally(cancel).then(resolve, reject);
  });
}
