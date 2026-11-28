// F-46, the "Ask the advisor" panel, shared by /app (the pick-a-position step) and /sandbox (its own step). It ranks
// the open positions with the deterministic engine, shows that at once, then adds Claude's checked explanation when
// it arrives. "Use this" only hands the suggestion to the page's own protect form: the trader still signs.
import { useEffect, useRef, useState } from "react";
import type { Facts } from "../../../sdk/src/advice.js";
import { ADVISE_URL, explain, sigmas } from "./api.js";
import { evidence, rank, type Open, type Stress } from "./engine.js";
import "./advisor.css";

const usdc = (x: number) => `${x.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`;
const usd = (x: number) => `$${x.toLocaleString("en-US", { maximumSignificantDigits: 6 })}`;

type View =
  | { kind: "idle" }
  | { kind: "ranking" }
  | { kind: "failed" }
  | { kind: "ready"; facts: Facts[]; texts: Record<string, string> | null };

interface Props {
  positions: Open[];
  onUse: (f: Facts) => void;
}

export function Advisor({ positions, onUse }: Props) {
  const [view, setView] = useState<View>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  // Another set of positions (a refresh, a trim, another account) makes the old answer stale: back to the button.
  const ids = positions.map((p) => `${p.coin}-${p.side}`).join();
  const [askedFor, setAskedFor] = useState(ids);
  if (askedFor !== ids) {
    setAskedFor(ids);
    setView({ kind: "idle" });
  }
  useEffect(() => () => abort.current?.abort(), [ids]);

  const ask = async () => {
    abort.current?.abort();
    const ac = (abort.current = new AbortController());
    setView({ kind: "ranking" });
    try {
      const [{ default: stress }, sigma] = await Promise.all([
        import("../../../sim/out/oct10-stress.json"),
        sigmas(
          positions.map((p) => p.coin),
          ac.signal,
        ),
      ]);
      if (ac.signal.aborted) return;
      const facts = rank(positions, sigma, stress as Stress);
      setView({ kind: "ready", facts, texts: null });
      if (!facts.length) return;
      const texts = await explain(ADVISE_URL, facts, ac.signal);
      if (!ac.signal.aborted) setView({ kind: "ready", facts, texts });
    } catch {
      // The replay data didn't load (a stale chunk after a deploy, the network): say so and offer the button again.
      if (!ac.signal.aborted) setView({ kind: "failed" });
    }
  };

  return (
    <section className="adv" aria-labelledby="adv-h" aria-busy={view.kind === "ranking"}>
      <div className="adv-h">
        <h3 id="adv-h">Talos Advisor</h3>
        <span className="tm-chip">reads and suggests, never signs</span>
      </div>
      {view.kind === "idle" && (
        <>
          <p className="ob-muted">
            Ranks your positions by liquidation risk, replays each through the worst hour of Oct 10, 2025, and drafts
            the protection for you to sign.
          </p>
          <button type="button" className="tm-btn" onClick={ask} disabled={!positions.length}>
            Ask the advisor
          </button>
        </>
      )}
      {view.kind === "ranking" && <p className="ob-muted">Replaying your positions through Oct 10…</p>}
      {view.kind === "failed" && (
        <>
          <p className="tm-error" role="alert">
            The advisor couldn't load its replay data. Your positions and the protect form are unchanged.
          </p>
          <button type="button" className="tm-btn tm-btn--ghost ob-small" onClick={ask}>
            Try again
          </button>
        </>
      )}
      {view.kind === "ready" && !view.facts.length && (
        <p className="ob-muted">
          No position the advisor can check: it covers SOL, BTC and ETH positions with a liquidation price.
        </p>
      )}
      {view.kind === "ready" && (
        <ol className="adv-list" aria-live="polite">
          {view.facts.map((f) => (
            <li key={f.id} data-risky={f.risky || undefined}>
              <div className="adv-row">
                <b>
                  {f.rank}. {f.coin} {f.side}
                </b>
                <span className={f.risky ? "tm-chip adv-risky" : "tm-chip"}>
                  {f.risky ? "protect this" : "no backup needed in the replay"}
                </span>
                <span className="ob-muted">{f.leverage}x</span>
              </div>
              <p className="adv-ev">{evidence(f)}</p>
              {view.texts === null ? (
                <p className="ob-muted adv-said">Writing the explanation…</p>
              ) : (
                view.texts[f.id] && (
                  <p className="adv-said">
                    {view.texts[f.id]} <span className="tm-tag">Claude, numbers checked</span>
                  </p>
                )
              )}
              {f.risky && (
                <>
                  <dl className="tr-sum adv-sum">
                    <div>
                      <dt>Backup</dt>
                      <dd>{usdc(f.backupUsdc)}</dd>
                    </div>
                    <div>
                      <dt>Alarm</dt>
                      <dd>{usd(f.alarmPrice)}</dd>
                    </div>
                    <div>
                      <dt>Most per rescue</dt>
                      <dd>{usdc(f.maxPerRescue)}</dd>
                    </div>
                    <div>
                      <dt>Most per hour</dt>
                      <dd>{usdc(f.maxPerHour)}</dd>
                    </div>
                  </dl>
                  {f.oct10?.verdict === "lost" ? (
                    <p className="ob-muted">No backup tried keeps this one open, so there is nothing to pre-fill.</p>
                  ) : (
                    <button
                      type="button"
                      className="tm-btn ob-small"
                      aria-label={`Use this for ${f.coin} ${f.side}`}
                      onClick={() => onUse(f)}
                    >
                      Use this
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      {view.kind === "ready" && view.texts !== null && view.facts.length > 0 && !Object.keys(view.texts).length && (
        <p className="tm-fine">
          The explanation isn't available right now; the numbers above are the advisor's result.
        </p>
      )}
    </section>
  );
}
