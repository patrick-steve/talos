// The 60-second path on /sandbox (F-42): connect → protect → crash → dashboard, the same four steps as /app and
// /dashboard. Connect and protect are simulated (no wallet, no signature: the judge borrows the funded test reserve);
// Crash is the terminal's real devnet rescue, and the dashboard step shows that rescue as /dashboard would.

export type Step = "connect" | "protect" | "crash" | "dashboard";
export const STEPS: Step[] = ["connect", "protect", "crash", "dashboard"];

export interface Tour {
  connected: boolean;
  protected: boolean;
  /** The tour's own Crash went out. It resets first, so the terminal's moment is null until this crash opens one. */
  crashed: boolean;
}

export const start: Tour = { connected: false, protected: false, crashed: false };

/** Where the walk is: the first step not done, and which are done. Each step needs the ones before it. A crash counts
 *  once its moment has opened; the dashboard step is done once that moment has ended (credited, refused, cut or
 *  failed). */
export function progress(
  t: Tour,
  moment: unknown,
  ended: boolean,
): { active: Step | null; done: Record<Step, boolean> } {
  const connect = t.connected;
  const protect = connect && t.protected;
  const crash = protect && t.crashed && moment !== null;
  const done: Record<Step, boolean> = { connect, protect, crash, dashboard: crash && ended };
  return { active: STEPS.find((s) => !done[s]) ?? null, done };
}
