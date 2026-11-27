// Pure data for scenes 9 and 12: the Oct 10 race rows from sim/out/oct10-lanes.json, what the cuts cost, and the SDK
// snippet cut from the README. No DOM, so the unit tests load it as is.

/** `totals` in oct10-lanes.json: positions liquidated per lane, of n. */
export interface Totals {
  n: number;
  none: number;
  static: number;
  rescueOnly: number;
  talos: number;
}

/** One `summary` row: a coin, leverage and side cell of the replay. */
export interface Cell {
  coin: string;
  lev: number;
  side: string;
  shrunkButSurvived: number;
  avgExposureAfterShrink: number | null;
}

export interface Lane {
  id: keyof Omit<Totals, "n">;
  label: string;
  lost: number;
  n: number;
  share: number; // lost / n, the bar's length
}

/** Story order: the two ways to lose, then Talos without and with the cut. */
const LANES: [Lane["id"], string][] = [
  ["none", "No backup"],
  ["static", "All 3x parked on the exchange"],
  ["rescueOnly", "Talos, backup only"],
  ["talos", "Talos, backup then cuts"],
];

export const race = (t: Totals): Lane[] =>
  LANES.map(([id, label]) => ({ id, label, lost: t[id], n: t.n, share: t[id] / t.n }));

/** Positions cut at least once, and the smallest and largest average size kept, with the cell each comes from. */
export function cutCost(cells: Cell[]) {
  const kept = cells.filter((c) => c.avgExposureAfterShrink !== null);
  const by = (pick: (a: number, b: number) => boolean) =>
    kept.reduce((a, c) => (pick(c.avgExposureAfterShrink!, a.avgExposureAfterShrink!) ? c : a));
  return {
    cut: cells.reduce((s, c) => s + c.shrunkButSurvived, 0),
    least: by((a, b) => a < b),
    most: by((a, b) => a > b),
  };
}

/** The `ts` block under the README's "For wallets" heading, so the page shows exactly what the SDK test runs. */
export function snippet(readme: string): string {
  const m = /^## For wallets\n[\s\S]*?^```ts\n([\s\S]*?)^```$/m.exec(readme);
  if (!m) throw new Error("README has no ts block under ## For wallets");
  return m[1].trimEnd();
}
