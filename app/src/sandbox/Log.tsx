// The keeper's log as the terminal shows it, newest first: time, seconds since the alarm, the step and its explorer
// link. Shared by /sandbox and /dashboard.
import type { LogItem } from "./state";

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const clock = (t: number) => new Date(t).toTimeString().slice(0, 8);
const LABEL = { solana: "Solana", circle: "Iris", hl: "Hyperliquid" } as const;

export function Log({ log, empty }: { log: LogItem[]; empty: string }) {
  if (!log.length) return <p className="tm-empty">{empty}</p>;
  return (
    <ol className="tm-log">
      {[...log].reverse().map((i) => (
        <li key={`${i.first ?? i.t}-${i.k}-${i.text}`} data-tone={i.tone}>
          <span>{clock(i.t)}</span>
          <span className="tm-dt">{i.sinceAlarm !== undefined ? secs(i.sinceAlarm) : ""}</span>
          <span>
            <b>{i.k}</b> {i.text}
            {i.n && i.n > 1 && <span className="tm-n"> ×{i.n}</span>}
          </span>
          {i.href && i.link ? (
            <a href={i.href} target="_blank" rel="noreferrer">
              {LABEL[i.link]} ↗
            </a>
          ) : (
            <span />
          )}
        </li>
      ))}
    </ol>
  );
}
