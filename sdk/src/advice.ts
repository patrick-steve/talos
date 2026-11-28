// F-46/F-48, the Talos Advisor's number guard: one position's facts (app/src/advisor/engine.ts), and the check that
// every number the agent writes appears, with its unit, in the facts or in what its tools returned for that position
// (app/src/advisor/tools.ts). Pure, so the browser, the Vercel function and tests/unit share it.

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

export type Unit = "%" | "x" | "USDC" | "$" | "";

/** Every number written in `s` with its unit, canonical: "$1,000.50" -> ["1000.5", "$"], "18.7%" -> ["18.7", "%"],
 *  "1x" -> ["1", "x"], "22 USDC" -> ["22", "USDC"], a bare "7" -> ["7", ""]. */
export function numbersIn(s: string): [string, Unit][] {
  return [...s.matchAll(/(\$\s?)?(\d[\d,]*(?:\.\d+)?)\s?(%|x\b|USDC\b)?/gi)].map((m) => [
    String(Number(m[2].replace(/,/g, ""))),
    (m[1] ? "$" : (m[3]?.toUpperCase().replace("X", "x") ?? "")) as Unit,
  ]);
}

type Allowed = Record<Unit, Set<string>>;

/** Which unit each result field is stated in: a percent is a distance, a move or the trim; a multiple a leverage or
 *  the backup; a USDC amount the backup or a cap (also as $); a $ a price. Other fields give no number. */
function unitsOf(key: string): Unit[] {
  if (key.endsWith("Pct")) return ["%"];
  if (key === "leverage" || key === "backupX") return ["x"];
  if (key === "backupUsdc" || key === "maxPerRescue" || key === "maxPerHour") return ["USDC", "$"];
  if (key === "mark" || key === "liqPx" || key === "alarmPrice") return ["$"];
  return [];
}

/** The numbers these objects (facts, tool results) allow, by unit, from their own fields and nested objects. A bare
 *  number is never allowed (the date is removed before the check). */
export function allowedFrom(objects: unknown[]): Allowed {
  const ok: Allowed = { "%": new Set(), x: new Set(), USDC: new Set(), $: new Set(), "": new Set() };
  const walk = (o: unknown) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "number" && Number.isFinite(v)) for (const u of unitsOf(k)) ok[u].add(String(v));
      else walk(v);
    }
  };
  objects.forEach(walk);
  return ok;
}

/** Claims the product never makes (tasks/design/product-truth.md): a position is never "safe" and nothing is
 *  guaranteed, and the keeper does sign rescues within the caps, so "Talos never signs" is false (the advisor never
 *  signs). Numbers are checked exactly; claims only against this list, so the prompt remains the main guard. */
const FALSE_CLAIMS = /\bsafe\b|\bguarantee|\brisk[- ]free\b|\bTalos (?:never|won't|will not|doesn't|does not) sign/i;

/** True when every number in `text` is allowed with its unit, the text makes none of the false claims above, and
 *  it is 1 to 4 sentences of plain prose. Limits: numbers sharing a unit can be swapped (a 9x leverage stated as a 9x
 *  backup), and a spelled-out number ("twice") is not caught; the prompt forbids both, and the engine's numbers always
 *  show beside it. */
export function groundedIn(text: string, ok: Allowed): boolean {
  if (FALSE_CLAIMS.test(text)) return false;
  const body = text.replace(/\b(?:Oct(?:ober)?\.? 10,? 2025|Oct(?:ober)?\.? 10)\b/g, "Oct-10");
  const sentences = body.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length;
  const nums = numbersIn(body.replace(/Oct-10/g, ""));
  return text.length <= 800 && sentences >= 1 && sentences <= 4 && nums.every(([n, u]) => ok[u].has(n));
}

/** `groundedIn` against one position's facts. */
export const grounded = (text: string, facts: Facts) => groundedIn(text, allowedFrom([facts]));
