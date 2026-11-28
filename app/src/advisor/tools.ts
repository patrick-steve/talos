// F-48, the Talos Advisor agent's tools: thin, read-only wrappers over the deterministic engine (engine.ts). The
// Vercel function (deploy/api/agent.ts) runs them for Claude; the browser runs the same calls again on its own inputs
// to rebuild every step and check every number, so nothing the server computes is shown. No I/O, no signer: the last
// tool only returns a pre-filled form.
import "../solana/buffer.js"; // before sdk/src/program.js, which uses Buffer as it loads
import { allowedFrom, OCT10, TRIM_PCT, type Facts } from "../../../sdk/src/advice.js";
import { MAINT } from "../../../sdk/src/lanes.js";
import { PYTH_FEEDS } from "../../../sdk/src/program.js";
import { BACKUP_X, rank, replayAt, sizeAt, type Open, type Stress } from "./engine.js";

export interface ToolCtx {
  open: Open[];
  sigma: Record<string, number>;
  stress: Stress;
}

/** Backups the agent may try, in multiples of the position's margin: none, then the engine's own steps. */
export const AGENT_BACKUP_X = [0, ...BACKUP_X];
export const MAX_POSITIONS = 10;

const positionId = { type: "string", description: 'A position id from get_positions, such as "SOL-long".' };
const backupX = {
  type: "number",
  enum: AGENT_BACKUP_X,
  description: "Backup in multiples of the position's margin (0 = no backup).",
};
const backupSize = { type: "number", enum: BACKUP_X, description: "Backup in multiples of the position's margin." };
const trim = { type: "boolean", description: "Also trim the position 25% at a time once the backup is spent." };
const schema = (properties: Record<string, object>) => ({
  type: "object" as const,
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/** The tool definitions Claude sees (strict: inputs always match these schemas). */
export const TOOLS = [
  {
    name: "get_positions",
    description:
      "The trader's open positions, most at risk first: leverage, mark and liquidation prices, distance to liquidation, today's alarm distance, and whether the engine counts it as risky.",
    input_schema: schema({}),
  },
  {
    name: "check_protectable",
    description: "Whether Talos can protect a market: a supported coin with a Pyth price feed and an Oct 10 replay.",
    input_schema: schema({ coin: { type: "string", description: 'A coin symbol, such as "SOL".' } }),
  },
  {
    name: "replay_oct10",
    description:
      "Replays one position through its coin's worst hour of Oct 10, 2025 with a backup (and optional trims), using the engine that decides real rescues. Returns survived or liquidated, the move and the backup in USDC.",
    input_schema: schema({ positionId, backupX, trim }),
  },
  {
    name: "size_backup",
    description:
      "What the trader would sign for a backup: the USDC amount, the alarm price and the per-rescue and per-hour caps.",
    input_schema: schema({ positionId, backupX: backupSize }),
  },
  {
    name: "draft_protection",
    description:
      "Your final answer for one position: pre-fills the protect form for the trader to review and sign. It cannot sign or submit anything. Call it once per position you recommend protecting.",
    input_schema: schema({
      positionId,
      backupX: backupSize,
      trim,
      reason: {
        type: "string",
        description: "1 to 3 short sentences for the trader: what you tried and why this setup.",
      },
    }),
  },
].map((t) => ({ ...t, strict: true as const }));

export type ToolName = (typeof TOOLS)[number]["name"];
export const isTool = (n: string): n is ToolName => TOOLS.some((t) => t.name === n);

const facts = (c: ToolCtx) => rank(c.open, c.sigma, c.stress);
function position(c: ToolCtx, input: Record<string, unknown>) {
  const id = String(input.positionId);
  const o = c.open.find((p) => `${p.coin}-${p.side}` === id);
  if (!o) throw new Error(`no open position ${id}; call get_positions for the ids`);
  return { id, o };
}
function multiple(input: Record<string, unknown>) {
  const x = input.backupX;
  if (typeof x !== "number" || !AGENT_BACKUP_X.includes(x)) throw new Error(`backupX must be one of ${AGENT_BACKUP_X}`);
  return x;
}
function replay(c: ToolCtx, input: Record<string, unknown>) {
  const { id, o } = position(c, input);
  const x = multiple(input);
  const t = input.trim === true;
  const r = replayAt(o, c.stress, x, t);
  if (!r) throw new Error(`no Oct 10 replay for ${o.coin}`);
  return {
    positionId: id,
    date: OCT10,
    backupX: x,
    backupUsdc: r.backupUsdc,
    trim: t,
    ...(t ? { trimPct: TRIM_PCT } : {}),
    movePct: r.movePct,
    result: r.liquidated ? ("liquidated" as const) : ("survived" as const),
  };
}
function size(c: ToolCtx, input: Record<string, unknown>) {
  const { id, o } = position(c, input);
  const x = multiple(input);
  if (x === 0) throw new Error("size a backup above 0x");
  return { positionId: id, backupX: x, ...sizeAt(o, x)! };
}

/** Runs one tool call. Throws on an input the tool can't answer; the message goes back to Claude as the error. */
export function runTool(c: ToolCtx, name: string, input: Record<string, unknown>) {
  switch (name) {
    case "get_positions":
      return {
        positions: facts(c).map((f) => ({
          id: f.id,
          coin: f.coin,
          side: f.side,
          risky: f.risky,
          leverage: f.leverage,
          mark: f.mark,
          liqPx: f.liqPx,
          distancePct: f.distancePct,
          alarmPct: f.alarmPct,
        })),
      };
    case "check_protectable": {
      const coin = String(input.coin).toUpperCase();
      const feed = Object.hasOwn(PYTH_FEEDS, coin);
      const replays = Object.hasOwn(MAINT, coin) && Object.keys(c.stress.paths).some((k) => k.startsWith(`${coin}-`));
      const reason = !feed ? "no Pyth price feed on Solana" : !replays ? "no Oct 10 replay for this market" : undefined;
      return { coin, protectable: feed && replays, pythFeed: feed, ...(reason ? { reason } : {}) };
    }
    case "replay_oct10":
      return replay(c, input);
    case "size_backup":
      return size(c, input);
    case "draft_protection": {
      const s = size(c, input); // a draft needs a backup: the protect form deposits one
      const r = replay(c, input);
      return {
        ...s,
        trim: r.trim,
        replay: r.result,
        status: "drafted for the trader to review and sign; nothing was signed or sent",
      } satisfies Draft & { status: string };
    }
  }
  throw new Error(`unknown tool ${name}`);
}

/** The pre-filled protect form: what "Use this" hands to the page. */
export interface Draft {
  positionId: string;
  backupX: number;
  backupUsdc: number;
  alarmPrice: number;
  maxPerRescue: number;
  maxPerHour: number;
  trim: boolean;
  replay: "survived" | "liquidated";
}
export interface Call {
  name: string;
  input: Record<string, unknown>;
  output?: unknown; // absent when the call failed
}

/** The numbers one position's reason may state: its facts as get_positions returned them, and every tool result
 *  about it. */
export function allowedFor(id: string, calls: Call[]) {
  return allowedFrom(
    calls.flatMap(({ name, output: o }) => {
      if (!o) return [];
      if (name === "get_positions") return (o as { positions: { id: string }[] }).positions.filter((p) => p.id === id);
      return (o as { positionId?: string }).positionId === id ? [o] : [];
    }),
  );
}

const label = (id: string) => id.replace("-", " ");
const usdc = (x: number) => `${x.toLocaleString("en-US")} USDC`;
const usd = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One line of the trail for a call, written by code from the call's own result (never by the model). */
export function stepLine(c: Call, byId: Record<string, Facts>): string {
  const i = c.input;
  const o = c.output as Record<string, unknown> | undefined;
  const id = String(i.positionId ?? "");
  const who = byId[id] ? `${label(id)} ${byId[id].leverage}x` : label(id);
  const setup = (x: number, t: boolean) =>
    x > 0 ? `with a ${x}x backup${t ? " and trims" : ""}` : t ? "with trims only" : "with no backup";
  if (!o) return `${c.name.replace(/_/g, " ")} failed; the agent moves on.`;
  switch (c.name) {
    case "get_positions": {
      const ps = (o as { positions: { risky: boolean }[] }).positions;
      return `Reading your open positions… ${ps.length} found, ${ps.filter((p) => p.risky).length} at risk.`;
    }
    case "check_protectable":
      return `Checking ${o.coin} can be protected… ${o.protectable ? "yes, it has a Pyth feed and an Oct 10 replay" : `no: ${o.reason}`}.`;
    case "replay_oct10":
      return `Replaying ${who} through Oct 10, 2025 ${setup(Number(i.backupX), i.trim === true)}… ${o.result}.`;
    case "size_backup":
      return `Sizing a ${i.backupX}x backup for ${label(id)}… ${usdc(Number(o.backupUsdc))}, alarm at ${usd(Number(o.alarmPrice))}.`;
    case "draft_protection":
      return `Drafting the protection for ${label(id)}: ${usdc(Number(o.backupUsdc))} backup${o.trim ? ", trims on" : ""}. Nothing is signed.`;
  }
  return c.name;
}

/** The request body rebuilt field by field: positions and each coin's σ, nothing else. Coins are symbols, sides an
 *  enum, numbers finite and bounded, so no free text reaches the prompt. Throws with the reason. */
export function parseRequest(body: unknown): { open: Open[]; sigma: Record<string, number> } {
  const b = (body ?? {}) as { positions?: unknown; sigma?: unknown };
  if (!Array.isArray(b.positions) || b.positions.length < 1 || b.positions.length > MAX_POSITIONS)
    throw new Error(`positions must be 1 to ${MAX_POSITIONS} items`);
  const num = (x: unknown, what: string) => {
    if (typeof x !== "number" || !Number.isFinite(x) || x <= 0 || x > 1e9)
      throw new Error(`${what} must be a positive number`);
    return x;
  };
  const seen = new Set<string>();
  const open = b.positions.map((raw, i): Open => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const coin = String(p.coin);
    if (!/^[A-Z0-9]{1,12}$/.test(coin)) throw new Error(`positions[${i}].coin is not a coin symbol`);
    if (p.side !== "long" && p.side !== "short") throw new Error(`positions[${i}].side must be long or short`);
    if (seen.has(`${coin}-${p.side}`)) throw new Error(`positions[${i}] repeats ${coin} ${p.side}`);
    seen.add(`${coin}-${p.side}`);
    return {
      coin,
      side: p.side,
      size: num(p.size, `positions[${i}].size`),
      mark: num(p.mark, `positions[${i}].mark`),
      liqPx: num(p.liqPx, `positions[${i}].liqPx`),
    };
  });
  const s = (b.sigma ?? {}) as Record<string, unknown>;
  const sigma: Record<string, number> = {};
  for (const coin of new Set(open.map((o) => o.coin))) {
    const v = Object.hasOwn(s, coin) ? s[coin] : 0;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`sigma.${coin} must be 0 to 1`);
    sigma[coin] = v;
  }
  return { open, sigma };
}
