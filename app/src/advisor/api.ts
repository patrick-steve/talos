// F-46/F-48, the advisor's I/O, all read-only: each coin's recent volatility from Hyperliquid's public candles, and
// POST /api/advise (a Vercel function, deploy/api/advise.ts), the agent's tool calls streamed as NDJSON. Each call is
// run again here with the browser's own inputs (tools.ts), so every step line and draft shown is computed locally and
// a reason is kept only if its numbers are in those local results. Both may fail; the panel then shows the ranked result.
import { EwmaVol } from "../../../sdk/src/alarm.js";
import { groundedIn } from "../../../sdk/src/advice.js";
import { allowedFor, runTool, type Call, type Draft, type ToolCtx } from "./tools.js";

// Mainnet candles even for a testnet account: the alarm should follow the real market's volatility.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#candle-snapshot
const INFO = "https://api.hyperliquid.xyz/info";
const VOL_MINUTES = 90;
export const ADVISE_TIMEOUT_MS = 25_000; // the function gives the agent 20 s
/** Same origin on Vercel; anywhere else (dev, the VM's copy) it 404s and the panel shows the numbers alone. */
export const ADVISE_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ADVISE_URL ?? "/api/advise";

/** EWMA volatility per sqrt(second) from 1-minute closes (EwmaVol spreads each minute's return over its 60 s). */
export function sigmaFromCandles(candles: { T: number; c: string }[]): number {
  const v = new EwmaVol();
  for (const k of candles) v.update(Number(k.c), k.T);
  return Number(v.sigma.toPrecision(3)); // 3 significant digits: the same ask within a minute is the same request
}

/** Each coin's sigma; a coin whose candles fail is left out, so its alarm sits at the coin's floor. */
export async function sigmas(coins: string[], signal: AbortSignal): Promise<Record<string, number>> {
  const now = Date.now();
  const out: Record<string, number> = {};
  await Promise.all(
    [...new Set(coins)].map(async (coin) => {
      try {
        const r = await fetch(INFO, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            type: "candleSnapshot",
            req: { coin, interval: "1m", startTime: now - VOL_MINUTES * 60_000, endTime: now },
          }),
          signal,
        });
        if (r.ok) out[coin] = sigmaFromCandles(await r.json());
      } catch {
        // no candles: the floor alone
      }
    }),
  );
  return out;
}

export type Step = Call & { draft?: Draft & { reason: string } };
export type Ending = "complete" | "cap" | "timeout" | "error";
const ENDINGS: Ending[] = ["complete", "cap", "timeout", "error"];

/** Runs the agent: `onStep` gets each tool call, recomputed here, as it streams in. Resolves with how it ended; any
 *  failure (network, status, a malformed line, the budget) is "error" or "timeout", never a throw. */
export async function advise(
  url: string,
  ctx: ToolCtx,
  onStep: (s: Step) => void,
  signal: AbortSignal,
): Promise<Ending> {
  const budget = AbortSignal.timeout(ADVISE_TIMEOUT_MS);
  const calls: Call[] = [];
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ positions: ctx.open, sigma: ctx.sigma }),
      signal: AbortSignal.any([signal, budget]),
    });
    if (!r.ok || !r.body) return "error";
    const lines = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await lines.read();
      buf += value ?? "";
      const parts = buf.split("\n");
      buf = done ? "" : parts.pop()!;
      for (const line of parts) {
        if (!line.trim()) continue;
        const e = JSON.parse(line) as { t: string; name?: string; input?: Record<string, unknown>; why?: Ending };
        if (e.t === "done") return ENDINGS.includes(e.why as Ending) ? (e.why as Ending) : "error";
        if (e.t !== "step" || typeof e.name !== "string" || !e.input || typeof e.input !== "object") continue;
        const step: Step = { name: e.name, input: e.input };
        try {
          step.output = runTool(ctx, e.name, e.input);
        } catch {
          // the server's call failed the same way: shown as a failed step
        }
        calls.push(step);
        if (e.name === "draft_protection" && step.output) {
          const d = step.output as Draft;
          const reason = typeof e.input.reason === "string" ? e.input.reason.trim() : "";
          step.draft = { ...d, reason: groundedIn(reason, allowedFor(d.positionId, calls)) ? reason : "" };
        }
        onStep(step);
      }
      if (done) return "error"; // the stream ended without its done line
    }
  } catch {
    return budget.aborted ? "timeout" : "error";
  }
}
