// A keeper event stream that stays up: EventSource reconnects on its own after a drop, but gives up for good on some
// failures (an HTTP error answer, a wrong content type), leaving readyState CLOSED. Then we open a new one, backing
// off 2 s, 4 s, ... up to 30 s, and back to 2 s once a connection opens. Shared by /sandbox and /dashboard.
import type { KeeperEvent } from "./state.js";

export interface Listener {
  open: () => void;
  event: (e: KeeperEvent) => void;
  offline: () => void;
}

export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 30_000;
export const nextBackoff = (ms: number) => Math.min(ms * 2, BACKOFF_MAX_MS);

/** Opens `url` and keeps it open; the server replays its recent events on every connect. Returns the stop. */
export function stream(url: string, on: Listener): () => void {
  let es: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = BACKOFF_MIN_MS;
  const start = () => {
    es = new EventSource(url);
    es.onopen = () => {
      delay = BACKOFF_MIN_MS;
      on.open();
    };
    es.onerror = () => {
      on.offline();
      if (es?.readyState !== EventSource.CLOSED) return; // the browser is retrying by itself
      es.close();
      timer = setTimeout(start, delay);
      delay = nextBackoff(delay);
    };
    es.onmessage = (m: MessageEvent<string>) => {
      try {
        on.event(JSON.parse(m.data) as KeeperEvent);
      } catch {
        // a line that is not JSON is skipped; the next event carries the state again
      }
    };
  };
  start();
  return () => {
    clearTimeout(timer);
    es?.close();
  };
}
