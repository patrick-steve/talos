// F-46, POST /advise: Claude phrases the advisor's deterministic result (sdk/src/advice.ts) in plain words. The key
// stays here, on the server. The route only reads and phrases: it never signs, holds no wallet and touches nothing
// the rescue path uses. Every text that states a number missing from its facts is dropped (keepGrounded), and any
// failure answers without texts, so the panel always shows the ranked numbers.
import Anthropic from "@anthropic-ai/sdk";
import { keepGrounded, parseFacts, type Facts } from "../../sdk/src/advice.js";
import { HttpError, type Route } from "./events.js";

export const MODEL = "claude-opus-5-5";
export const TIMEOUT_MS = 6_000;

/** Facts in, one text per position id out. */
export type Explain = (facts: Facts[]) => Promise<Record<string, string>>;

const SYSTEM = `You explain the Talos Advisor's results to a trader who holds leveraged perpetual positions on Hyperliquid.
The input is JSON: one object per position, already ranked and sized by deterministic code. For each position write
2 to 4 short, plain sentences: how close it is to liquidation, what the Oct 10, 2025 replay shows (oct10.bare is the
result with no backup; oct10.verdict "backup" means the suggested backup of oct10.backupX times its margin survives,
"trims" means it also needed 25% trims, "lost" means nothing tried survived), and what is suggested (backupUsdc, the
alarm price and the caps). If risky is false, say the replay found no need for a backup; never call a position safe.
Rules: use only numbers that appear in the input, written as digits exactly as they appear there, each with its unit:
percents (the *Pct fields) with %, multiples (leverage, backupX) with x, USDC amounts (backupUsdc, maxPerRescue,
maxPerHour) as "N USDC", prices (mark, liqPx, alarmPrice) with $. Write the date as Oct 10, 2025. Never compute,
round or spell out a number, and never write a number without its unit (no counts, no ranks, no seconds). No hype, no predictions, no advice
beyond the input. You may end with: the advisor never signs; you decide and sign the protection. Never say Talos never
signs (the keeper signs rescues within the caps), and never call a position safe.`;

const SCHEMA = {
  type: "object",
  properties: {
    positions: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, text: { type: "string" } },
        required: ["id", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["positions"],
  additionalProperties: false,
};

/** The Claude call: low effort (this is phrasing, not reasoning), structured output, no retries inside the budget. */
export function claudeExplainer(client: Anthropic, timeoutMs = TIMEOUT_MS): Explain {
  return async (facts) => {
    const res = await client.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 4_000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: "user", content: JSON.stringify(facts) }],
      },
      { timeout: timeoutMs, maxRetries: 0 },
    );
    if (res.stop_reason !== "end_turn") throw new Error(`model stopped: ${res.stop_reason}`);
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const out: Record<string, string> = {};
    for (const p of (JSON.parse(text) as { positions: { id: string; text: string }[] }).positions) out[p.id] = p.text;
    return out;
  };
}

export interface AdviseDeps {
  explain: Explain;
  allow: (ip: string) => boolean; // per caller
  allowAll: () => boolean; // all callers together, per minute and per day: bounds the API bill
  log?: (line: string) => void;
  now?: () => number;
}

export const CACHE_MS = 60_000; // the same facts within a minute get the same texts (every /sandbox visitor asks alike)
const CACHE_MAX = 500;

export function adviseRoute(d: AdviseDeps): Record<string, Route> {
  const now = d.now ?? Date.now;
  const cache = new Map<string, { at: number; texts: Record<string, string> }>();
  return {
    "/advise": async (body, { ip }) => {
      const facts = parseFacts(body); // a 400 with the reason
      const key = JSON.stringify(facts);
      const hit = cache.get(key);
      if (hit && now() - hit.at < CACHE_MS) return { texts: hit.texts };
      if (!d.allow(ip) || !d.allowAll()) throw new HttpError(429, "too many requests, try again in a minute");
      try {
        const texts = keepGrounded(await d.explain(facts), facts);
        if (cache.size >= CACHE_MAX) cache.clear();
        cache.set(key, { at: now(), texts });
        return { texts };
      } catch (e) {
        d.log?.(`advise: ${(e as Error).message}`.slice(0, 200));
        return { texts: {} }; // the panel shows the deterministic result without prose
      }
    },
  };
}
