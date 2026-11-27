// Keeper event stream (B-27): every step with a millisecond timestamp, to a JSONL log and to
// Server-Sent Events at http://<host>:<port>/events for the app's distance, alarm and latency views.
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { PublicKey } from "@solana/web3.js";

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
/** `ip` is the caller as Caddy reports it (the last X-Forwarded-For hop), else the socket address; `query` the URL's
 *  search parameters (GET routes read `?reserve=` from it). */
export interface RouteCtx {
  ip: string;
  query?: URLSearchParams;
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
  /** Drops a reserve's latest `watching` and `backup`: call when its position stops being watched. */
  forget: (reserve: string) => void;
  /** Open SSE clients. */
  clientCount: () => number;
}

export interface EventsOptions {
  /** Reserves whose history is never evicted (the keeper passes "is it watched"). */
  pinned?: (reserve: string) => boolean;
}

const RECENT_MAX = 500; // replayed to each new unfiltered SSE client
export const PER_RESERVE_MAX = 100; // events kept per reserve for a filtered replay
export const RESERVES_MAX = 256; // reserves with a kept history; past it the unpinned one heard from longest ago goes
export const RESERVE_QUERY_MAX = 20; // reserves one request may filter on
const STICKY = ["watching", "backup"] as const; // sent once or on change: the latest per reserve is always replayed
const BODY_MAX = 10_000; // bytes; routes take small JSON commands only
const CONSOLE_MAX = 220; // characters per console line; the JSONL log keeps the full event

/** The `reserve` filter of a request: null when absent, else the distinct reserves named by repeated
 *  `?reserve=` parameters. Each must be a canonical base58 public key; anything else is a 400. */
export function reserveFilter(query: URLSearchParams | undefined): Set<string> | null {
  const named = query?.getAll("reserve") ?? [];
  if (!named.length) return null;
  if (named.length > RESERVE_QUERY_MAX) throw new HttpError(400, `at most ${RESERVE_QUERY_MAX} reserve parameters`);
  for (const r of named) {
    let ok = false;
    try {
      ok = new PublicKey(r).toBase58() === r; // the constructor also takes leading zeros and other spellings
    } catch {
      // not base58, or not 32 bytes
    }
    if (!ok) throw new HttpError(400, `reserve must be a base58 public key: ${r.slice(0, 64)}`);
  }
  return new Set(named);
}

interface Kept {
  seq: number; // emission order, to merge several reserves' histories
  ev: KeeperEvent;
}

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
  { pinned = () => false }: EventsOptions = {},
): Promise<Events> {
  /** Each SSE client with its reserve filter (null: every event). */
  const clients = new Map<ServerResponse, Set<string> | null>();
  const recent: KeeperEvent[] = [];
  /** Per reserve: its last PER_RESERVE_MAX non-tick events. Map order is recency: every event, tick included, moves
   *  its reserve to the end; past RESERVES_MAX the first reserve not `pinned` (not watched) is dropped. Reserve "" (discovery
   *  errors, `registered`) has no history here: no filter can name it. */
  const byReserve = new Map<string, Kept[]>();
  /** The latest of each STICKY type per reserve, outside the eviction above: `watching` is sent once and `backup`
   *  only on change, so a new client always gets them. Only watched positions emit them, and `forget` drops a
   *  reserve's when it stops being watched, so this holds at most one pair per watched position. */
  const sticky = new Map<string, Map<string, KeeperEvent>>();
  const stickyOf = (r: string) => STICKY.flatMap((type) => sticky.get(r)?.get(type) ?? []);
  let seq = 0;
  mkdirSync(dirname(logFile), { recursive: true });

  /** The replay for a filter: the unfiltered one is the global history; a filtered one is only those reserves'. */
  function replay(filter: Set<string> | null): KeeperEvent[] {
    if (!filter) {
      const st = [...sticky.keys()].flatMap(stickyOf);
      return [...st.filter((s) => !recent.includes(s)), ...recent];
    }
    const kept = [...filter].flatMap((r) => byReserve.get(r) ?? []).sort((a, b) => a.seq - b.seq);
    const st = [...filter].flatMap(stickyOf).filter((s) => !kept.some((k) => k.ev === s));
    return [...st, ...kept.map((k) => k.ev)];
  }

  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    // Not `new URL()`: it throws on request targets such as `//[/events`, which would kill the keeper.
    const target = req.url ?? "";
    const q = target.indexOf("?");
    const path = q < 0 ? target : target.slice(0, q);
    const query = new URLSearchParams(q < 0 ? "" : target.slice(q + 1));
    let filter: Set<string> | null = null;
    if (req.method !== "OPTIONS" && (path === "/events" || path === "/recent")) {
      try {
        filter = reserveFilter(query);
      } catch (e) {
        return json(res, errorStatus(e), errorBody(e));
      }
    }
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
      for (const e of replay(filter)) res.write(`data: ${toJson(e)}\n\n`);
      clients.set(res, filter);
      req.on("close", () => clients.delete(res));
    } else if (path === "/recent") {
      json(res, 200, filter ? replay(filter) : recent);
    } else if (req.method === "GET" && gets[path]) {
      gets[path]({ ip: callerIp(req), query }).then(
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
          .then(() => routes[path](body ? JSON.parse(body) : {}, { ip: callerIp(req), query }))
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
    const kept = ev.reserve ? (byReserve.get(ev.reserve) ?? []) : null;
    if (kept) {
      byReserve.delete(ev.reserve); // re-inserted last: the most recently heard from
      byReserve.set(ev.reserve, kept);
      if (byReserve.size > RESERVES_MAX)
        for (const r of byReserve.keys())
          if (!pinned(r)) {
            byReserve.delete(r);
            break;
          }
    }
    if ((STICKY as readonly string[]).includes(ev.type)) {
      const m = sticky.get(ev.reserve) ?? new Map<string, KeeperEvent>();
      sticky.set(ev.reserve, m.set(ev.type, ev));
    }
    // Ticks arrive every second per position: live stream only, kept out of the log and replay.
    if (ev.type !== "tick") {
      recent.push(ev);
      if (recent.length > RECENT_MAX) recent.shift();
      kept?.push({ seq: seq++, ev });
      if (kept && kept.length > PER_RESERVE_MAX) kept.shift();
      appendFileSync(logFile, line + "\n");
      console.log(new Date(ev.t).toISOString(), ev.type, line.slice(0, CONSOLE_MAX));
    }
    for (const [c, filter] of clients) if (!filter || filter.has(ev.reserve)) c.write(`data: ${line}\n\n`);
  };

  const close = () =>
    new Promise<void>((resolve, reject) => {
      for (const c of clients.keys()) c.end();
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections(); // idle keep-alive sockets would otherwise hold close() open
    });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () =>
      resolve({
        emit,
        close,
        port: (server.address() as AddressInfo).port,
        forget: (r) => void sticky.delete(r),
        clientCount: () => clients.size,
      }),
    );
  });
}
