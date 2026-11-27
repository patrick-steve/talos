// The sandbox's line to the keeper: its Server-Sent Events stream and the Crash / Reset routes (keeper/src/events.ts),
// under one base URL. On the server Caddy maps /api/* to the keeper (deploy/Caddyfile.template).
import type { KeeperEvent } from "./state";

export const KEEPER_URL = (import.meta.env.VITE_KEEPER_URL ?? "https://52-175-126-142.sslip.io/api").replace(/\/$/, "");

export interface Listener {
  open: () => void;
  event: (e: KeeperEvent) => void;
  offline: () => void;
}

/** EventSource reconnects on its own after a drop, and the server replays its recent events on every connect. */
export function connect(on: Listener): () => void {
  const es = new EventSource(`${KEEPER_URL}/events`);
  es.onopen = on.open;
  es.onerror = on.offline;
  es.onmessage = (m: MessageEvent<string>) => {
    try {
      on.event(JSON.parse(m.data) as KeeperEvent);
    } catch {
      // a line that is not JSON is skipped; the next event carries the state again
    }
  };
  return () => es.close();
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
