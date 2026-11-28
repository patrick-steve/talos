// The sandbox's line to the keeper: its Server-Sent Events stream and the Crash / Reset routes (keeper/src/events.ts),
// under one base URL. On the server Caddy maps /api/* to the keeper (deploy/Caddyfile.template).
import { sandboxReserve } from "./state";
import { BACKOFF_MIN_MS, nextBackoff, stream, type Listener } from "./stream";

export const KEEPER_URL = (import.meta.env.VITE_KEEPER_URL ?? "https://52-175-126-142.sslip.io/api").replace(/\/$/, "");

/** The sandbox reserve's stream, kept open (stream.ts); the server replays its recent events on every connect. Asks
 *  /health which reserve is the sandbox's first, retrying with the stream's backoff while the keeper is down (an
 *  unfiltered stream would mix in the real reserves the keeper also watches). A keeper that answers without a sandbox
 *  position gets the unfiltered stream. */
export function connect(on: Listener): () => void {
  let stop: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  let delay = BACKOFF_MIN_MS;
  const ask = () =>
    fetch(`${KEEPER_URL}/health`, { signal: AbortSignal.timeout(5_000) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`health ${r.status}`))))
      .then(
        (h) => {
          if (done) return;
          const r = sandboxReserve(h);
          stop = stream(`${KEEPER_URL}/events${r ? `?reserve=${r}` : ""}`, on);
        },
        () => {
          if (done) return;
          on.offline();
          timer = setTimeout(ask, delay);
          delay = nextBackoff(delay);
        },
      );
  void ask();
  return () => {
    done = true;
    clearTimeout(timer);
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
