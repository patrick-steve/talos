// Keeper event stream (B-27): every step with a millisecond timestamp, to a JSONL log and to
// Server-Sent Events at http://<host>:<port>/events for the app's distance, alarm and latency views.
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";

export type EventType =
  | "watching"
  | "tick"
  | "alarm"
  | "alarm_cleared"
  | "position_closed"
  | "error"
  // rescue executor (keeper/src/rescue.ts)
  | "rescue_planned"
  | "rescue_sent"
  | "solana_confirmed"
  | "hl_credited"
  | "margin_added"
  | "rescue_skipped"
  | "rescue_failed"
  | "reserve_empty"
  | "refused_cap"
  | "shrunk"
  | "backup" // the reserve and its limits, emitted on change (Rescuer.backup)
  // judge sandbox (keeper/src/sandbox.ts)
  | "sandbox_price"
  // sign-up (keeper/src/signup.ts, keeper/src/discover.ts)
  | "registered"
  | "unwatched";

export interface KeeperEvent {
  type: EventType;
  t: number;
  reserve: string;
  [k: string]: unknown;
}

export type EmitInput = Omit<KeeperEvent, "t"> & { t?: number };
export type Emit = (e: EmitInput) => void;
/** `ip` is the caller as Caddy reports it (the last X-Forwarded-For hop), else the socket address. */
export interface RouteCtx {
  ip: string;
}
export type Route = (body: unknown, ctx: RouteCtx) => Promise<unknown>;
/** GET routes answer with JSON and take no body. */
export type GetRoute = (ctx: RouteCtx) => Promise<unknown>;

/** A route error with its own status (for example 429); any other throw is a 400. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Events {
  emit: Emit;
  close: () => Promise<void>;
  port: number;
}

const RECENT_MAX = 500; // replayed to each new SSE client
const BODY_MAX = 10_000; // bytes; routes take small JSON commands only
const CONSOLE_MAX = 220; // characters per console line; the JSONL log keeps the full event

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(toJson(body));
}

const errorStatus = (e: unknown) => (e instanceof HttpError ? e.status : 400);
const errorBody = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

/** The server binds to loopback, so a remote caller always comes through Caddy, which appends the client address
 *  to X-Forwarded-For. Only the last hop is Caddy's own; earlier ones are whatever the client sent. */
export function callerIp(req: IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(xff) ? xff.join(",") : (xff ?? "")).split(",").map((h) => h.trim());
  return hops.filter(Boolean).at(-1) ?? req.socket.remoteAddress ?? "";
}

/** Resolves once listening, so `port: 0` reports the port actually bound. */
export function startEvents(
  port: number,
  logFile: string,
  routes: Record<string, Route> = {},
  gets: Record<string, GetRoute> = {},
): Promise<Events> {
  const clients = new Set<ServerResponse>();
  const recent: KeeperEvent[] = [];
  /** The latest `backup` per reserve: it is sent only on change, so a long run of refusals could push it out of
   *  `recent`; a new client always gets it. */
  const backups = new Map<string, KeeperEvent>(); // also the latest `watching`, keyed "watching:<reserve>"
  mkdirSync(dirname(logFile), { recursive: true });

  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const path = req.url?.split("?")[0] ?? "";
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST, GET");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.writeHead(204).end();
    } else if (path === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.flushHeaders(); // a new client with nothing to replay still gets its response now
      for (const b of backups.values()) if (!recent.includes(b)) res.write(`data: ${toJson(b)}\n\n`);
      for (const e of recent) res.write(`data: ${toJson(e)}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
    } else if (path === "/recent") {
      json(res, 200, recent);
    } else if (req.method === "GET" && gets[path]) {
      gets[path]({ ip: callerIp(req) }).then(
        (out) => json(res, 200, out),
        (e: unknown) => json(res, errorStatus(e), errorBody(e)),
      );
    } else if (req.method === "POST" && routes[path]) {
      // JSON only: a text/plain POST skips the browser preflight, so any page could otherwise call a route.
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      let body = "";
      let tooBig = false;
      req.on("data", (c) => {
        if (tooBig) return; // keep draining so the client still gets the 400
        body += c;
        tooBig = body.length > BODY_MAX;
      });
      req.on("end", () => {
        if (tooBig) return json(res, 400, { error: `body over ${BODY_MAX} bytes` });
        Promise.resolve()
          .then(() => routes[path](body ? JSON.parse(body) : {}, { ip: callerIp(req) }))
          .then((out) => json(res, 200, out ?? { ok: true }))
          .catch((e: unknown) => json(res, errorStatus(e), errorBody(e)));
      });
    } else {
      res.writeHead(404).end();
    }
  });

  const emit: Emit = (e) => {
    const ev = { t: Date.now(), ...e } as KeeperEvent;
    const line = toJson(ev);
    // Ticks arrive every second per position: live stream only, kept out of the log and replay.
    if (ev.type === "backup") backups.set(ev.reserve, ev);
    if (ev.type === "watching") backups.set(`watching:${ev.reserve}`, ev);
    if (ev.type !== "tick") {
      recent.push(ev);
      if (recent.length > RECENT_MAX) recent.shift();
      appendFileSync(logFile, line + "\n");
      console.log(new Date(ev.t).toISOString(), ev.type, line.slice(0, CONSOLE_MAX));
    }
    for (const c of clients) c.write(`data: ${line}\n\n`);
  };

  const close = () =>
    new Promise<void>((resolve, reject) => {
      for (const c of clients) c.end();
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections(); // idle keep-alive sockets would otherwise hold close() open
    });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ emit, close, port: (server.address() as AddressInfo).port }));
  });
}
