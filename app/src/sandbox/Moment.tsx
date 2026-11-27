// The rescue moment: a full-bleed layer over the sandbox from the alarm to the honest end. A stopwatch from the event
// times, the Solana -> Circle -> Hyperliquid rail with each stop's real state and link, the liquidation line and the
// cuts. Not a dialog: it takes focus on open, Escape or Close hands it back, and nothing traps it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StateGlyph } from "../ShieldGauge";
import { pct, type GaugeState } from "../gauge";
import { end, links, stops, type End, type Moment as M, type StopState } from "./state";

const GLYPH: Record<StopState, GaugeState> = {
  waiting: "watching",
  sent: "acting",
  confirmed: "saved",
  burned: "saved",
  credited: "saved",
  pending: "tooFast",
  refused: "unknown",
  failed: "unknown",
};

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const usd = (x: number) => `$${x.toFixed(2)}`;

/** Runs on the local clock from the latest step until the moment ends, then shows the last step's own time. */
function useStopwatch(last: number, frozen: boolean) {
  const [base] = useState(() => performance.now() - last);
  const [now, setNow] = useState(base + last);
  useEffect(() => {
    if (frozen) return;
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, [frozen]);
  return frozen ? last : Math.max(last, now - base);
}

/** Why the backup could not pay, per limit (state.ts refusal). */
const REFUSED = {
  empty: "the vault is empty",
  cap: "the hour's cap is spent",
  lifetime: "this testnet address reached Hyperliquid's lifetime deposit limit",
} as const;

function solanaWord(m: M, s: StopState): string {
  if (s === "refused") return `Not sent: ${REFUSED[m.refused ?? "cap"]}`;
  if (s === "failed") return `Not sent: ${m.failed}`;
  const waiting = m.dryRun ? "Dry run: the keeper sends nothing" : "Waiting for the keeper";
  const word = s === "confirmed" ? "Confirmed" : s === "sent" ? "Sent" : waiting;
  return m.amount ? `${word}, ${m.amount} USDC` : word;
}

function headline(e: End | null): string {
  if (!e) return "Talos is acting.";
  if (e.kind === "cut") return `Still open at ${pct(e.size)} of the size.`;
  if (e.kind === "credited") return "Backup credited to the Hyperliquid testnet balance.";
  if (e.kind === "pending") return "Sent on Solana, burned through Circle. The testnet credit is pending.";
  if (e.kind === "refused") return `Not sent: ${REFUSED[e.why]}. The position is unchanged.`;
  if (e.kind === "dry") return "Dry run: the keeper alarmed and sends nothing.";
  return `The rescue didn't go out: ${e.why}.`;
}

function Stop(p: {
  name: string;
  state: StopState;
  word: string;
  at?: number;
  link?: string;
  label: string;
  children?: ReactNode;
}) {
  return (
    <li className="stop" data-state={p.state}>
      <h3>{p.name}</h3>
      <p className="stop-word">
        <StateGlyph state={GLYPH[p.state]} />
        <span>
          {p.word}
          {p.at !== undefined && <span className="stop-at"> +{secs(p.at)}</span>}
        </span>
      </p>
      {p.children}
      {p.link && (
        <a href={p.link} target="_blank" rel="noreferrer">
          {p.label}
        </a>
      )}
    </li>
  );
}

type Props = { m: M; hlUser?: string; price?: number; onClose: () => void; controls: ReactNode };

export function Moment({ m, hlUser, price, onClose, controls }: Props) {
  const head = useRef<HTMLHeadingElement>(null);
  const e = end(m);
  const watch = useStopwatch(m.last, e !== null);
  const st = stops(m);
  const l = links(m.sig, hlUser);
  const liqs = [m.liqFrom, ...m.cuts.map((c) => c.liqPx)];
  const cut = m.cuts.at(-1);
  const size = cut?.sizeAfter ?? 1;
  // The liquidation line on a scale from just below its lowest point to the price, so each cut slides it left.
  const top = Math.max(price ?? m.liqFrom, m.liqFrom);
  const span = top - Math.min(...liqs) || 1;
  const [lo, hi] = [Math.min(...liqs) - span * 0.8, top + span * 0.4];
  const x = (v: number) => ((v - lo) / (hi - lo)) * 100;

  useEffect(() => head.current?.focus(), []);
  useEffect(() => {
    const key = (k: KeyboardEvent) => k.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);

  const unsent = e !== null && m.sent === undefined; // ended with nothing sent: no burn or credit will come
  const words = {
    solana: solanaWord(m, st.solana),
    circle: st.circle === "burned" ? "Burned for a fast transfer" : unsent ? "Nothing to burn" : "Waiting for the burn",
    hl:
      st.hl === "credited"
        ? `Credited${m.usdc ? `, ${m.usdc.toFixed(2)} USDC` : ""}`
        : st.hl === "pending"
          ? "Pending (testnet issue)"
          : unsent
            ? "Nothing to credit"
            : "Waiting for the credit",
  };
  // One line for screen readers: the furthest step reached.
  const latest = cut
    ? `Cut 25%, size ${pct(cut.sizeAfter)}`
    : st.hl !== "waiting"
      ? words.hl
      : st.circle === "burned"
        ? words.circle
        : words.solana;

  return (
    <section className="moment" aria-labelledby="moment-title" data-end={e?.kind}>
      <div className="moment-bar">
        <p className="test-tag">Test mode · devnet</p>
        <button type="button" className="check-button" onClick={onClose}>
          Close <kbd>Esc</kbd>
        </button>
      </div>
      <div className="moment-body">
        <p className="moment-watch" aria-hidden="true">
          <span>+{secs(watch)}</span> since the alarm
        </p>
        <h2 id="moment-title" ref={head} tabIndex={-1}>
          {headline(e)}
        </h2>
        <ol className="moment-rail" data-burned={st.circle === "burned" || undefined} data-hl={st.hl}>
          <Stop
            name="Solana devnet"
            state={st.solana}
            word={words.solana}
            at={m.confirmed ?? m.sent}
            link={l.solana}
            label="Solana Explorer"
          />
          <Stop
            name="Circle CCTP V2"
            state={st.circle}
            word={words.circle}
            at={m.confirmed}
            link={l.circle}
            label="Circle's record (Iris sandbox)"
          />
          <Stop
            name="Hyperliquid testnet"
            state={st.hl}
            word={words.hl}
            at={m.credited}
            link={st.hl === "waiting" ? undefined : l.hl}
            label="Testnet balance"
          >
            {st.hl === "pending" && (
              <p className="stop-note">
                The keeper stopped waiting for the credit. Circle completes these transfers, but the Hyperliquid testnet
                has not credited them yet (open, see the rescue log).
              </p>
            )}
          </Stop>
        </ol>

        <div className="moment-liq">
          <p>
            Liquidation line <span className="num">{liqs.map(usd).join(" → ")}</span>
            {price !== undefined && (
              <>
                {" "}
                · price <span className="num">{usd(price)}</span>
              </>
            )}
          </p>
          <div className="liq-track" aria-hidden="true">
            <span className="liq-mark" data-label="liq" style={{ transform: `translateX(${x(liqs.at(-1)!)}%)` }} />
            {price !== undefined && (
              <span className="price-mark" data-label="price" style={{ transform: `translateX(${x(price)}%)` }} />
            )}
          </div>
          <div className="size-row">
            <span>
              Size <span className="num">{pct(size)}</span>
            </span>
            <span className="size-track" aria-hidden="true">
              <span className="size-bar" style={{ transform: `scaleX(${size})` }} />
            </span>
          </div>
        </div>

        {m.cuts.length > 0 && (
          <ol className="cuts">
            {m.cuts.map((c) => (
              <li key={c.at}>
                <StateGlyph state="cut" />
                <span className="num">+{secs(c.at)}</span> cut 25%: size {pct(c.sizeBefore)} → {pct(c.sizeAfter)},
                liquidation <span className="num">{usd(c.liqPx)}</span>
              </li>
            ))}
          </ol>
        )}
        {m.refused && m.cuts.length === 0 && (
          <p>
            The backup can't pay now. A reserve opted in to the cut trims the position 25% instead, at most once a
            minute; no cut has come here.
          </p>
        )}
        <p className="caveat">
          Test mode: the rescue and the transfer are real on devnet; the position and its cut are simulated.
        </p>
        <div className="moment-controls">{controls}</div>
        <p className="sr-status" aria-live="polite">
          {latest}
        </p>
      </div>
    </section>
  );
}
