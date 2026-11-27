// The sandbox's line to the keeper: its Server-Sent Events stream and the Crash / Reset routes (keeper/src/events.ts),
// under one base URL. On the server Caddy maps /api/* to the keeper (deploy/Caddyfile.template).
import { sandboxReserve } from "./state";
import { stream, type Listener } from "./stream";

export const KEEPER_URL = (import.meta.env.VITE_KEEPER_URL ?? "https://52-175-126-142.sslip.io/api").replace(/\/$/, "");

/** The sandbox reserve's stream, kept open (stream.ts); the server replays its recent events on every connect. Asks
 *  /health which reserve is the sandbox's first; if that fails, the unfiltered stream. */
export function connect(on: Listener): () => void {
  let stop: (() => void) | null = null;
  let done = false;
  fetch(`${KEEPER_URL}/health`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((h) => {
      if (done) return;
      const r = sandboxReserve(h);
      stop = stream(`${KEEPER_URL}/events${r ? `?reserve=${r}` : ""}`, on);
    });
  return () => {
    done = true;
    stop?.();
  };
}

/** POSTs a button. The keeper only accepts JSON bodies (no simple-request CSRF), and answers 400 with { error }. */
export async function press(what: "crash" | "reset"): Promise<void> {
  const r = await fetch(`${KEEPER_URL}/${what}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (r.ok) return;
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `the keeper answered ${r.status}`);
}
