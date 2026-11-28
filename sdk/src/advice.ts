// F-46, the Talos Advisor's contract between the deterministic step (app/src/advisor/engine.ts) and the phrasing
// step (keeper/src/advise.ts): the facts one position's explanation may use, their validation, and the guard that
// every number the model states appears in those facts. Pure, so the app, the keeper and tests/unit share it.

export type Verdict = "survives" | "backup" | "trims" | "lost";

/** The replay's day, the only date the facts carry. */
export const OCT10 = "Oct 10, 2025";
/** One trim cuts the position by this many percent (sdk/src/lanes.ts SHRINK_FRACTION). */
export const TRIM_PCT = 25;

/** One position's facts, numbers rounded as the panel shows them: the model may only restate these. */
export interface Facts {
  id: string; // `${coin}-${side}`
  rank: number; // 1 = most at risk
  coin: string;
  side: "long" | "short";
  risky: boolean;
  leverage: number; // effective: size x mark / the margin implied by the liquidation price
  mark: number;
  liqPx: number;
  distancePct: number; // mark to liquidation
  alarmPct: number; // the alarm distance today (volatility, sdk/src/alarm.ts)
  oct10: {
    date: typeof OCT10;
    movePct: number;
    bare: "survived" | "liquidated";
    verdict: Verdict;
    backupX: number;
    trimPct: typeof TRIM_PCT;
  } | null;
  backupUsdc: number;
  alarmPrice: number;
  maxPerRescue: number;
  maxPerHour: number;
}

export const MAX_POSITIONS = 10;
const COIN = /^[A-Z0-9]{1,12}$/;
const VERDICTS: Verdict[] = ["survives", "backup", "trims", "lost"];

function num(x: unknown, what: string, max = 1e9): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > max) throw new Error(`${what} must be a number`);
  return x;
}

/** The request body as facts, rebuilt field by field: nothing the caller sends reaches the model unless it is one of
 *  these fields, and every string is an enum, a coin symbol or a fixed date. Throws on anything else. */
export function parseFacts(body: unknown): Facts[] {
  const list = (body as { positions?: unknown } | null)?.positions;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_POSITIONS)
    throw new Error(`positions must be 1 to ${MAX_POSITIONS} items`);
  return list.map((raw, i) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const coin = String(p.coin);
    if (!COIN.test(coin)) throw new Error(`positions[${i}].coin is not a coin symbol`);
    if (p.side !== "long" && p.side !== "short") throw new Error(`positions[${i}].side must be long or short`);
    const o = p.oct10 as Record<string, unknown> | null | undefined;
    let oct10: Facts["oct10"] = null;
    if (o) {
      if (o.date !== OCT10) throw new Error(`positions[${i}].oct10.date`);
      if (o.bare !== "survived" && o.bare !== "liquidated") throw new Error(`positions[${i}].oct10.bare`);
      if (!VERDICTS.includes(o.verdict as Verdict)) throw new Error(`positions[${i}].oct10.verdict`);
      oct10 = {
        date: OCT10,
        movePct: num(o.movePct, "movePct", 100),
        bare: o.bare,
        verdict: o.verdict as Verdict,
        backupX: num(o.backupX, "backupX", 100),
        trimPct: TRIM_PCT,
      };
    }
    return {
      id: `${coin}-${p.side}`,
      rank: num(p.rank, "rank", MAX_POSITIONS),
      coin,
      side: p.side,
      risky: p.risky === true,
      leverage: num(p.leverage, "leverage", 1000),
      mark: num(p.mark, "mark"),
      liqPx: num(p.liqPx, "liqPx"),
      distancePct: num(p.distancePct, "distancePct", 10_000), // a short's liquidation can sit far above its mark
      alarmPct: num(p.alarmPct, "alarmPct", 100),
      oct10,
      backupUsdc: num(p.backupUsdc, "backupUsdc"),
      alarmPrice: num(p.alarmPrice, "alarmPrice"),
      maxPerRescue: num(p.maxPerRescue, "maxPerRescue"),
      maxPerHour: num(p.maxPerHour, "maxPerHour"),
    };
  });
}

export type Unit = "%" | "x" | "USDC" | "$" | "";

/** Every number written in `s` with its unit, canonical: "$1,000.50" -> ["1000.5", "$"], "18.7%" -> ["18.7", "%"],
 *  "1x" -> ["1", "x"], "22 USDC" -> ["22", "USDC"], a bare "7" -> ["7", ""]. */
export function numbersIn(s: string): [string, Unit][] {
  return [...s.matchAll(/(\$\s?)?(\d[\d,]*(?:\.\d+)?)\s?(%|x\b|USDC\b)?/gi)].map((m) => [
    String(Number(m[2].replace(/,/g, ""))),
    (m[1] ? "$" : (m[3]?.toUpperCase().replace("X", "x") ?? "")) as Unit,
  ]);
}

/** Which facts each unit may state: a percent is a distance, a move or the trim; a multiple a leverage or the backup;
 *  a USDC or $ amount the backup or a cap; a $ also a price. A bare number is never allowed (the date is removed first). */
function allowed(f: Facts): Record<Unit, Set<string>> {
  const s = (xs: (number | undefined)[]) => new Set(xs.filter((x) => x !== undefined).map(String));
  const usdc = [f.backupUsdc, f.maxPerRescue, f.maxPerHour];
  return {
    "%": s([f.distancePct, f.alarmPct, f.oct10?.movePct, f.oct10?.trimPct]),
    x: s([f.leverage, f.oct10?.backupX]),
    USDC: s(usdc),
    $: s([...usdc, f.mark, f.liqPx, f.alarmPrice]),
    "": new Set(),
  };
}

/** Claims the product never makes (tasks/design/product-truth.md): a position is never "safe" and nothing is
 *  guaranteed, and the keeper does sign rescues within the caps, so "Talos never signs" is false (the advisor never
 *  signs). Numbers are checked exactly; claims only against this list, so the prompt remains the main guard. */
const FALSE_CLAIMS = /\bsafe\b|\bguarantee|\brisk[- ]free\b|\bTalos (?:never|won't|will not|doesn't|does not) sign/i;

/** True when every number in `text` is one of its facts with the matching unit, the text makes none of the false
 *  claims above, and it is 1 to 4 sentences of plain prose. Limits: facts sharing a unit can be swapped (a 9x leverage
 *  stated as a 9x backup), and a spelled-out number ("twice") is not caught; the prompt forbids both, and the
 *  deterministic line always shows beside it. */
export function grounded(text: string, facts: Facts): boolean {
  if (FALSE_CLAIMS.test(text)) return false;
  const body = text.replace(/\b(?:Oct(?:ober)?\.? 10,? 2025|Oct(?:ober)?\.? 10)\b/g, "Oct-10");
  const ok = allowed(facts);
  const sentences = body.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length;
  const nums = numbersIn(body.replace(/Oct-10/g, ""));
  return text.length <= 800 && sentences >= 1 && sentences <= 4 && nums.every(([n, u]) => ok[u].has(n));
}

/** The model's texts that pass the guard, by position id; the rest are dropped and that position shows no prose. */
export function keepGrounded(texts: Record<string, string>, facts: Facts[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of facts) {
    const t = texts[f.id];
    if (typeof t === "string" && grounded(t, f)) out[f.id] = t.trim();
  }
  return out;
}
