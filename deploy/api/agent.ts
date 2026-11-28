// F-48, the Talos Advisor as an agent: Claude runs a tool-use loop over the read-only tools in
// app/src/advisor/tools.ts and decides what to investigate, then drafts the protection for each risky position. It
// never signs: no tool writes, and this module imports no wallet, keeper or rescue code. At most MAX_CALLS tool calls
// and DEADLINE_MS in total. Each call is emitted as it runs (name and input only; the browser recomputes the result),
// and a draft's reason is dropped unless every number in it came from a tool result for that position.
import type Anthropic from "@anthropic-ai/sdk";
import { groundedIn } from "../../sdk/src/advice.js";
import { rank } from "../../app/src/advisor/engine.js";
import { TOOLS, allowedFor, isTool, runTool, type Call, type ToolCtx } from "../../app/src/advisor/tools.js";

export const MODEL = "claude-opus-5-5";
export const MAX_CALLS = 8;
export const DEADLINE_MS = 20_000;

export type AgentEvent =
  | { t: "step"; name: string; input: Record<string, unknown> }
  | { t: "done"; why: "complete" | "cap" | "timeout" | "error" };

type Create = (
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
  opts: { timeout: number; maxRetries: number; signal: AbortSignal },
) => Promise<Anthropic.Beta.BetaMessage>;

export const SYSTEM = `You are the Talos Advisor, an agent that investigates a trader's leveraged Hyperliquid perpetual positions and drafts protection for them. Talos protection is a USDC backup on Solana that the Talos keeper sends to the position when it nears liquidation, with optional 25% trims once the backup is spent. Your tools only read and compute; you cannot sign, send or change anything, and the trader reviews and signs every draft.

How to work:
- Call get_positions first. Investigate the positions marked risky, most at risk first; leave the others alone.
- For each one, call replay_oct10 with a 1x backup, together with check_protectable on its coin (once per coin; skip it when more than 2 positions are risky, to save calls). If the replay is liquidated, try a larger backup (2x, then 3x), or trim on with the backup you have. Stop at the smallest setup that survives.
- Then call draft_protection once for that position with the setup that survived, or the strongest one you tried if none did. Its reason is 1 to 3 short sentences for the trader: what you tried and why this setup.
- You have ${MAX_CALLS} tool calls in total: never repeat a call, and call tools in parallel when they don't depend on each other. When every risky position has a draft, stop without further text.

Rules for the reason: use only numbers that appear in your tool results for that position, written exactly as they appear there, each with its unit: percents (fields ending in Pct) with %, multiples (leverage, backupX) with x, USDC amounts as "N USDC", prices with $. Write the date as Oct 10, 2025. Never compute, round or spell out a number, and never write a number without its unit. Never call a position safe, never promise an outcome, and never say Talos never signs (the keeper signs rescues within the caps).`;

/** Runs the loop; `emit` gets each tool call as it runs and a final `done`. Never throws: an API failure ends with
 *  `done: error` (the panel then shows the deterministic result for every position without a draft). */
export async function runAgent(o: {
  create: Create;
  ctx: ToolCtx;
  emit: (e: AgentEvent) => void;
  now?: () => number;
  log?: (line: string) => void;
  signal?: AbortSignal; // the caller went away: stop paying for the loop
}) {
  const now = o.now ?? Date.now;
  const end = now() + DEADLINE_MS;
  const ac = new AbortController();
  const stop = () => ac.abort();
  o.signal?.addEventListener("abort", stop);
  let timedOut = false;
  const risky = rank(o.ctx.open, o.ctx.sigma, o.ctx.stress)
    .filter((f) => f.risky)
    .map((f) => f.id);
  const calls: Call[] = [];
  const drafted = new Set<string>();
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: "Investigate my open positions and draft protection for each one at risk." },
  ];
  const done = (why: Extract<AgentEvent, { t: "done" }>["why"]) => o.emit({ t: "done", why });
  try {
    for (;;) {
      const left = end - now();
      if (left <= 0) return done("timeout");
      // One clock: the abort at the deadline. The SDK's own timeout sits past it, so a late call reads as "timeout".
      const timer = setTimeout(() => ((timedOut = true), ac.abort()), left);
      const res = await o
        .create(
          {
            model: MODEL,
            max_tokens: 8_000, // thinking is always on for this model
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: "low" },
            cache_control: { type: "ephemeral" },
            system: SYSTEM,
            tools: TOOLS,
            messages,
          },
          { timeout: left + 5_000, maxRetries: 1, signal: ac.signal },
        )
        .finally(() => clearTimeout(timer));
      if (res.stop_reason === "end_turn") return done("complete");
      if (res.stop_reason !== "tool_use") throw new Error(`model stopped: ${res.stop_reason}`);
      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      let capped = false;
      // Drafts last, so a draft's reason is checked against the replays Claude asked for in the same turn.
      const uses = res.content.flatMap((b) => (b.type === "tool_use" ? [b] : []));
      const ordered = [
        ...uses.filter((b) => b.name !== "draft_protection"),
        ...uses.filter((b) => b.name === "draft_protection"),
      ];
      for (const b of ordered) {
        if (calls.length >= MAX_CALLS) {
          capped = true;
          results.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: "tool budget spent" });
          continue;
        }
        const input = (b.input ?? {}) as Record<string, unknown>;
        const call: Call = { name: b.name, input };
        calls.push(call);
        try {
          if (!isTool(b.name)) throw new Error(`unknown tool ${b.name}`);
          call.output = runTool(o.ctx, b.name, input);
          results.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(call.output) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: (e as Error).message });
        }
        let shown = input;
        if (b.name === "draft_protection" && call.output) {
          const id = String(input.positionId);
          drafted.add(id);
          const reason = typeof input.reason === "string" ? input.reason.trim() : "";
          shown = { ...input, reason: groundedIn(reason, allowedFor(id, calls)) ? reason : "" };
        }
        o.emit({ t: "step", name: b.name, input: shown });
      }
      if (capped || calls.length >= MAX_CALLS) return done(risky.every((id) => drafted.has(id)) ? "complete" : "cap");
      // Every risky position has its draft: the agent's answer is complete, so skip the closing turn.
      if (risky.length && risky.every((id) => drafted.has(id))) return done("complete");
      messages.push({ role: "user", content: results });
    }
  } catch (e) {
    o.log?.(`advise: ${(e as Error).message}`.slice(0, 200));
    return done(timedOut ? "timeout" : "error");
  } finally {
    o.signal?.removeEventListener("abort", stop);
  }
}
