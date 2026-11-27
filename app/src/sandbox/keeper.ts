// The sandbox's line to the keeper: its Server-Sent Events stream and the Crash / Reset routes (keeper/src/events.ts),
// under one base URL. On the server Caddy maps /api/* to the keeper (deploy/Caddyfile.template).
import { stream, type Listener } from "./stream";

export const KEEPER_URL = (import.meta.env.VITE_KEEPER_URL ?? "https://52-175-126-142.sslip.io/api").replace(/\/$/, "");

/** The whole stream, kept open (stream.ts); the server replays its recent events on every connect. */
export const connect = (on: Listener): (() => void) => stream(`${KEEPER_URL}/events`, on);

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
