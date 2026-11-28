// F-46, POST /api/advise as a Vercel function: the same route as the keeper's (keeper/src/advise.ts: input rebuilt,
// number guard, 60 s cache, 6 s Claude timeout), served from Vercel because the keeper's VM sits in a region the
// Anthropic API doesn't serve. ANTHROPIC_API_KEY is a Vercel environment variable; it never reaches the browser.
// Bundled into web-dist/api/advise.mjs by scripts/build-web.sh. Limits are per warm instance, plus the daily cap.
import type { IncomingMessage, ServerResponse } from "node:http";
import Anthropic from "@anthropic-ai/sdk";
import { adviseRoute, claudeExplainer } from "../../keeper/src/advise.js";
import { HttpError } from "../../keeper/src/events.js";
import { rateLimiter } from "../../keeper/src/signup.js";

const perCaller = rateLimiter(6, 60_000);
const minute = rateLimiter(60, 60_000);
const day = rateLimiter(2_000, 86_400_000);
const route = adviseRoute({
  explain: claudeExplainer(new Anthropic()),
  allow: perCaller,
  allowAll: () => minute("all") && day("all"),
  log: (l) => console.error(l),
})["/advise"];

const send = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    return send(res, 415, { error: "JSON only" });
  // Vercel's edge sets x-forwarded-for to the client address.
  const ip =
    String(req.headers["x-forwarded-for"] ?? "")
      .split(",")[0]
      .trim() || "unknown";
  try {
    send(res, 200, await route(req.body, { ip }));
  } catch (e) {
    send(res, e instanceof HttpError ? e.status : 400, { error: e instanceof Error ? e.message : String(e) });
  }
}
