// F-46/F-48, the "Ask the advisor" panel, shared by /app (the pick-a-position step) and /sandbox (its own step). Claude
// runs as an agent over read-only tools; each tool call streams in, is recomputed here and shown as a step of the
// trail. Then the ranked positions: a drafted one shows the agent's setup and checked reason, the rest the
// deterministic result, which is also the whole answer when the agent fails or runs out of time. "Use this" only
// hands the draft to the page's own protect form: the trader still signs.
import { useEffect, useRef, useState } from "react";
import type { Facts } from "../../../sdk/src/advice.js";
import { ADVISE_URL, advise, sigmas, type Ending, type Step } from "./api.js";
import { evidence, rank, type Open, type Stress } from "./engine.js";
import { stepLine, type Draft } from "./tools.js";
import "./advisor.css";

const usdc = (x: number) => `${x.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`;
const usd = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type View =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "run"; facts: Facts[]; steps: Step[]; ending: Ending | null };

interface Props {
  positions: Open[];
  onUse: (d: Draft) => void;
}

/** The engine's own recommendation, when the agent drafted nothing for this position. */
const fallback = (f: Facts): Draft => ({
  positionId: f.id,
  backupX: f.oct10?.backupX ?? 0,
  backupUsdc: f.backupUsdc,
  alarmPrice: f.alarmPrice,
  maxPerRescue: f.maxPerRescue,
  maxPerHour: f.maxPerHour,
  trim: true,
  replay: f.oct10?.verdict === "lost" ? "liquidated" : "survived",
});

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
    setView({ kind: "loading" });
    try {
      const [{ default: stress }, sigma] = await Promise.all([
        import("../../../sim/out/oct10-stress.json"),
        sigmas(
          positions.map((p) => p.coin),
          ac.signal,
        ),
      ]);
      if (ac.signal.aborted) return;
      const ctx = { open: positions, sigma, stress: stress as Stress };
      const facts = rank(positions, sigma, ctx.stress);
      if (!facts.length) return setView({ kind: "run", facts, steps: [], ending: "complete" });
      setView({ kind: "run", facts, steps: [], ending: null });
      const ending = await advise(
        ADVISE_URL,
        ctx,
        (s) => !ac.signal.aborted && setView((v) => (v.kind === "run" ? { ...v, steps: [...v.steps, s] } : v)),
        ac.signal,
      );
      if (!ac.signal.aborted) setView((v) => (v.kind === "run" ? { ...v, ending } : v));
    } catch {
      // The replay data didn't load (a stale chunk after a deploy, the network): say so and offer the button again.
      if (!ac.signal.aborted) setView({ kind: "failed" });
    }
  };

  const byId = view.kind === "run" ? Object.fromEntries(view.facts.map((f) => [f.id, f])) : {};
  const drafts: Record<string, Step["draft"]> = {};
  if (view.kind === "run") for (const s of view.steps) if (s.draft) drafts[s.draft.positionId] = s.draft;
  const ran = view.kind === "run" && view.ending !== null;

  return (
    <section
      className="adv"
      aria-labelledby="adv-h"
      aria-busy={view.kind === "loading" || (view.kind === "run" && !ran)}
    >
      <div className="adv-h">
        <h3 id="adv-h">Talos Advisor</h3>
        <span className="tm-chip">an agent: reads and drafts, never signs</span>
      </div>
      {view.kind === "idle" && (
        <>
          <p className="ob-muted">
            Claude investigates your positions with Talos's own tools: it replays each risky one through the worst hour
            of Oct 10, 2025, tries bigger backups or trims until one survives, and drafts the protection for you to
            sign.
          </p>
          <button type="button" className="tm-btn" onClick={ask} disabled={!positions.length}>
            Ask the advisor
          </button>
        </>
      )}
      {view.kind === "loading" && <p className="ob-muted">Reading your positions…</p>}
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
      {view.kind === "run" && !view.facts.length && (
        <p className="ob-muted">
          No position the advisor can check: it covers SOL, BTC and ETH positions with a liquidation price.
        </p>
      )}
      {view.kind === "run" && view.facts.length > 0 && (
        <ol className="adv-trail" aria-live="polite" aria-label="What the agent did">
          {view.steps.map((s, i) => (
            <li key={i}>{stepLine(s, byId)}</li>
          ))}
          {!ran && <li className="adv-thinking">{view.steps.length ? "Thinking…" : "Starting the agent…"}</li>}
        </ol>
      )}
      {ran && view.kind === "run" && (
        <ol className="adv-list">
          {view.facts.map((f) => {
            const d = drafts[f.id];
            // A draft the replay liquidated never hides an engine setup that survived: the card offers that one.
            const rec = d && !(d.replay === "liquidated" && f.oct10?.verdict !== "lost") ? d : fallback(f);
            return (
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
                {d && (
                  <p className="adv-said">
                    <b>
                      Agent's draft: {d.backupX}x backup{d.trim ? ", trims on" : ""}; it {d.replay} the replay.
                    </b>{" "}
                    {d.reason && (
                      <>
                        {d.reason} <span className="tm-tag">Claude, numbers checked</span>
                      </>
                    )}
                  </p>
                )}
                {(f.risky || d) && (
                  <>
                    <dl className="tr-sum adv-sum">
                      <div>
                        <dt>Backup</dt>
                        <dd>{usdc(rec.backupUsdc)}</dd>
                      </div>
                      <div>
                        <dt>Alarm</dt>
                        <dd>{usd(rec.alarmPrice)}</dd>
                      </div>
                      <div>
                        <dt>Most per rescue</dt>
                        <dd>{usdc(rec.maxPerRescue)}</dd>
                      </div>
                      <div>
                        <dt>Most per hour</dt>
                        <dd>{usdc(rec.maxPerHour)}</dd>
                      </div>
                    </dl>
                    {rec.replay === "liquidated" ? (
                      <p className="ob-muted">No setup tried keeps this one open, so there is nothing to pre-fill.</p>
                    ) : (
                      <button
                        type="button"
                        className="tm-btn ob-small"
                        aria-label={`Use this for ${f.coin} ${f.side}`}
                        onClick={() => onUse(rec)}
                      >
                        Use this
                      </button>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {ran && view.kind === "run" && view.facts.length > 0 && (
        <Note ending={view.ending!} facts={view.facts} drafts={drafts} />
      )}
    </section>
  );
}

function Note({ ending, facts, drafts }: { ending: Ending; facts: Facts[]; drafts: Record<string, unknown> }) {
  const missing = facts.some((f) => f.risky && !drafts[f.id]);
  if (!missing && ending === "complete") return null;
  const why = {
    complete: "The agent left some positions without a draft",
    cap: "The agent used its 8 tool calls",
    timeout: "The agent ran out of time",
    error: "The agent isn't available right now",
  }[ending];
  return (
    <p className="tm-fine">
      {why}; {Object.keys(drafts).length ? "positions without a draft show" : "the cards show"} the advisor's
      deterministic result.
    </p>
  );
}
