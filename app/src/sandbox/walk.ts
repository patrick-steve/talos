// The 60-second path on /sandbox (F-42): connect → advise → protect → crash → dashboard, the steps of /app and
// /dashboard. Connect and protect are simulated (no wallet, no signature: the judge borrows the funded test reserve);
// advise is the real Talos Advisor on the test position (F-46), and it may be skipped;
// Crash is the terminal's real devnet keeper, and the dashboard step shows what it did as /dashboard would.

export type Step = "connect" | "advise" | "protect" | "crash" | "dashboard";
export const STEPS: Step[] = ["connect", "advise", "protect", "crash", "dashboard"];

/** How long the crash step waits for its moment before it lets the judge press again (no alarm opened: a cooldown, a
 *  dry-run keeper, a skipped rescue). The keeper ticks every second and confirms on devnet in about 1 s. */
export const CRASH_WAIT_MS = 25_000;
/** A moment that opened this long before the press still counts: a `rescue_sent` opens one back-dated by its
 *  secondsSinceAlarm, and the keeper's clock runs a little behind the latest event we saw. */
const SLACK_MS = 2_000;

export interface Tour {
  connected: boolean;
  advised: boolean; // the advisor's suggestion was used, or the step skipped
  protected: boolean;
  /** Keeper-clock time of the latest event when the tour's own Crash went out; absent until then. */
  pressedAt?: number;
  /** The moment this crash opened, kept once seen: another viewer's Reset or a reconnect clears the terminal's
   *  moment, not this one. */
  opened?: number;
}

export const start: Tour = { connected: false, advised: false, protected: false };

/** Does this moment belong to the tour's crash? The first moment that opens after the press does; later, only that
 *  same moment (its updates as steps arrive). */
export function owns(t: Tour, moment: { t0: number } | null): boolean {
  if (!moment || t.pressedAt === undefined) return false;
  return t.opened === undefined ? moment.t0 >= t.pressedAt - SLACK_MS : moment.t0 === t.opened;
}

/** Where the walk is: the first step not done, and which are done. Each step needs the ones before it. The crash
 *  counts once its moment opened; the dashboard step once that moment ended. */
export function progress(t: Tour, ended: boolean): { active: Step | null; done: Record<Step, boolean> } {
  const connect = t.connected;
  const advise = connect && t.advised;
  const protect = advise && t.protected;
  const crash = protect && t.opened !== undefined;
  const done: Record<Step, boolean> = { connect, advise, protect, crash, dashboard: crash && ended };
  return { active: STEPS.find((s) => !done[s]) ?? null, done };
}
