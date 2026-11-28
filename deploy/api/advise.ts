// F-46/F-48, POST /api/advise as a Vercel function: the Talos Advisor agent (deploy/api/agent.ts), answered as NDJSON so
// each tool call reaches the panel as it runs. Served from Vercel because the keeper's VM sits in a region the
// Anthropic API doesn't serve. ANTHROPIC_API_KEY is a Vercel environment variable; it never reaches the browser.
// Bundled into web-dist/api/advise.mjs by scripts/build-web.sh; vercel.json gives it maxDuration 30 s for the 20 s loop.
// Limits are per warm instance, plus the daily cap; the same request within a minute replays the cached events.
import type { IncomingMessage, ServerResponse } from "node:http";
import Anthropic from "@anthropic-ai/sdk";
import stress from "../../sim/out/oct10-stress.json" with { type: "json" };
import type { Stress } from "../../app/src/advisor/engine.js";
import { parseRequest } from "../../app/src/advisor/tools.js";
import { rateLimiter } from "../../keeper/src/signup.js";
import { runAgent, type AgentEvent } from "./agent.js";

export const CACHE_MS = 60_000;
const CACHE_MAX = 500;

export interface AdviseDeps {
  create: Parameters<typeof runAgent>[0]["create"];
  allow: (ip: string) => boolean; // per caller
  allowAll: () => boolean; // all callers together, per minute and per day: bounds the API bill
  now?: () => number;
  log?: (line: string) => void;
}

/** The handler, with its model call and limits injected (tests/unit/advisor-agent.test.ts). */
export function advise(d: AdviseDeps) {
  const now = d.now ?? Date.now;
  const cache = new Map<string, { at: number; events: AgentEvent[] }>();
  return async (req: IncomingMessage & { body?: unknown }, res: ServerResponse) => {
    const fail = (status: number, error: string) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error }));
    if (req.method !== "POST") return fail(405, "POST only");
    if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return fail(415, "JSON only");
    let parsed;
    try {
      parsed = parseRequest(req.body);
    } catch (e) {
      return fail(400, (e as Error).message);
    }
    const key = JSON.stringify(parsed);
    const hit = cache.get(key);
    // Vercel's edge sets x-forwarded-for to the client address.
    const ip =
      String(req.headers["x-forwarded-for"] ?? "")
        .split(",")[0]
        .trim() || "unknown";
    if (!(hit && now() - hit.at < CACHE_MS) && !(d.allow(ip) && d.allowAll()))
      return fail(429, "too many requests, try again in a minute");
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    const send = (e: AgentEvent) => res.write(`${JSON.stringify(e)}\n`);
    if (hit && now() - hit.at < CACHE_MS) {
      hit.events.forEach(send);
      return res.end();
    }
    const events: AgentEvent[] = [];
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    await runAgent({
      signal: gone.signal,
      create: d.create,
      ctx: { ...parsed, stress: stress as Stress },
      emit: (e) => (events.push(e), send(e)),
      now,
      log: d.log,
    });
    // Only a complete answer is cached: a timeout or a cap would replay a partial one for a minute.
    if (JSON.stringify(events.at(-1)) === JSON.stringify({ t: "done", why: "complete" })) {
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(key, { at: now(), events });
    }
    res.end();
  };
}

const perCaller = rateLimiter(6, 60_000);
const minute = rateLimiter(60, 60_000);
const day = rateLimiter(2_000, 86_400_000);
let client: Anthropic | undefined;

export default advise({
  create: (params, opts) => (client ??= new Anthropic()).beta.messages.create(params, opts),
  allow: perCaller,
  allowAll: () => minute("all") && day("all"),
  log: (l) => console.error(l),
});
