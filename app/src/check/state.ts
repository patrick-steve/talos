// The address check's states as a pure reducer: idle -> invalid | loading (3 real steps) -> results | empty | error.
// No DOM, so the unit tests load it as is.
import type { Replay } from "../../../sdk/src/replay.js";

export type Step = 1 | 2 | 3;
export type State =
  | { kind: "idle" }
  | { kind: "invalid"; input: string }
  | { kind: "loading"; address: string; step: Step; found: number | null; since: number | null; slow: boolean }
  | { kind: "results"; address: string; results: Replay[]; found: number; since: number | null }
  | { kind: "empty"; address: string; since: number | null }
  | { kind: "error"; address: string };

export type Action =
  | { type: "submit"; input: string }
  | { type: "found"; n: number; since: number | null } // since: ms of the oldest fill when the history was capped
  | { type: "replaying" }
  | { type: "slow" }
  | { type: "done"; results: Replay[] }
  | { type: "fail" }
  | { type: "retry" };

/** A HyperCore address is an EVM address: 0x and 40 hex characters. */
export const isAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s.trim());

const loading = (address: string): State => ({
  kind: "loading",
  address,
  step: 1,
  found: null,
  since: null,
  slow: false,
});

export function reduce(s: State, a: Action): State {
  if (a.type === "submit") {
    const input = a.input.trim();
    return isAddress(input) ? loading(input.toLowerCase()) : { kind: "invalid", input };
  }
  if (a.type === "retry") return s.kind === "error" ? loading(s.address) : s;
  if (s.kind !== "loading") return s; // a late event from a run that was replaced
  switch (a.type) {
    case "found":
      return a.n
        ? { ...s, step: 2, found: a.n, since: a.since }
        : { kind: "empty", address: s.address, since: a.since };
    case "replaying":
      return { ...s, step: 3 };
    case "slow":
      return { ...s, slow: true };
    case "done":
      return { kind: "results", address: s.address, results: a.results, found: s.found ?? 0, since: s.since };
    case "fail":
      return { kind: "error", address: s.address };
  }
}
