// "Would Talos have saved you?": paste an address and its real liquidations are replayed with both moves. Explainer,
// field, real loading steps, summary, cards, the empty and error states with the Oct 10 sample, next steps,
// methodology and share text. Every state change is spoken by one live region.
import { useEffect, useReducer, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { StateGlyph } from "../ShieldGauge";
import { ShieldLogo } from "../ShieldLogo";
import { summarize, type Replay, type Summary } from "../../../sdk/src/replay.js";
import { runCheck } from "./api.js";
import * as copy from "./copy.js";
import { ChartKey, ResultCard, ResultRow } from "./ResultCard";
import { SAMPLE } from "./sample";
import { isAddress, reduce, type State } from "./state.js";

const IDLE: State = { kind: "idle" };

function Explainer() {
  return (
    <div className="check-explainer">
      <p>{copy.EXPLAINER.intro}</p>
      <ol>
        {copy.EXPLAINER.steps.map(([title, body]) => (
          <li key={title}>
            <strong>{title}</strong> {body}
          </li>
        ))}
      </ol>
      <p>{copy.EXPLAINER.outro}</p>
    </div>
  );
}

function Loading({ s }: { s: Extract<State, { kind: "loading" }> }) {
  return (
    <div className="check-loading">
      <span className="check-spin">
        <ShieldLogo size={48} decorative />
      </span>
      <ol className="check-steps">
        {copy.STEPS.map((text, i) => {
          const state = i + 1 < s.step ? "saved" : i + 1 === s.step ? "acting" : "watching";
          return (
            <li key={text} data-state={state} aria-current={state === "acting" ? "step" : undefined}>
              {state === "acting" ? (
                // Working: a turning ring segment, not an arrow (an arrow reads as "upload").
                <span className="check-busy" aria-hidden="true" />
              ) : (
                <StateGlyph state={state} />
              )}
              {text}
            </li>
          );
        })}
      </ol>
      {s.found !== null && <p className="caveat">{copy.found(s.found)}</p>}
      {s.slow && <p>{copy.SLOW}</p>}
    </div>
  );
}

/** The first results show as full cards, the rest as rows that open in place. */
const FULL = 2;
/** The most glyphs the tally shows in its one row. */
const TALLY = 12;

/** The payoff: how many stayed open, out of how many checked, as a big numeral, a row of outcome glyphs landing one by
 * one, and the shield settling green when any stayed open. The sentence under it says the same in words. */
function Score({ results, s }: { results: Replay[]; s: Summary }) {
  const kept = s.saved + s.cut;
  // One glyph per checked result, so the glyphs count what the numeral's "/ checked" counts; past TALLY, a "+N".
  const checked = results.filter((r) => r.outcome !== "unknown");
  const shown = checked.slice(0, TALLY);
  const more = checked.length - shown.length;
  return (
    <div
      className="check-hero"
      data-kept={kept > 0 || undefined}
      style={{ "--n": shown.length + (more > 0 ? 1 : 0) } as CSSProperties}
      aria-hidden="true"
    >
      <span className="check-shield">
        <ShieldLogo size={96} decorative />
      </span>
      <p className="check-score">
        <span className="check-kept">{kept}</span>
        <span className="check-of">/ {s.checked}</span>
      </p>
      <ol className="check-tally">
        {shown.map((r, i) => (
          <li key={`${r.liq.coin}${r.liq.time}`} data-state={r.outcome} style={{ "--i": i } as CSSProperties}>
            <StateGlyph state={r.outcome} />
          </li>
        ))}
        {more > 0 && (
          <li className="check-more" style={{ "--i": TALLY } as CSSProperties}>
            +{more}
          </li>
        )}
      </ol>
    </div>
  );
}

function Share({ summary }: { summary: Summary | null }) {
  const [copied, setCopied] = useState("");
  const text = `${copy.share(summary)} ${location.origin}${location.pathname}`;
  const copyText = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("Copied."),
      () => setCopied("Couldn't copy; select the text instead."),
    );
  return (
    <div className="check-share">
      <h3>Share it</h3>
      <p className="check-share-text">{text}</p>
      <button type="button" className="check-button" onClick={copyText}>
        Copy text
      </button>
      <span role="status">{copied}</span>
    </div>
  );
}

function Next({ summary }: { summary: Summary | null }) {
  return (
    <>
      <div className="check-next">
        <h3>{copy.NEXT.title}</h3>
        <p className="check-actions">
          {copy.NEXT.links.map(([text, href], i) => (
            <a key={href} className={i === 0 ? "check-button check-primary" : "check-button"} href={href}>
              {text}
            </a>
          ))}
        </p>
        <p className="aside">{copy.NEXT.small}</p>
      </div>
      <details className="check-method">
        <summary>Methodology</summary>
        {copy.METHOD.map((p) => (
          <p key={p}>{p}</p>
        ))}
      </details>
      <Share summary={summary} />
    </>
  );
}

function status(s: State): string {
  if (s.kind === "loading") return `${copy.STEPS[s.step - 1]}${s.found ? ` ${copy.found(s.found)}.` : ""}`;
  if (s.kind === "results") return copy.summary(summarize(s.results), s.results.length, s.found, s.since).headline;
  if (s.kind === "empty") return copy.EMPTY.headline(s.since);
  if (s.kind === "error") return copy.FAILED;
  return "";
}

export function Check() {
  const [state, dispatch] = useReducer(reduce, IDLE);
  // The landing's address box links here as /check.html?address=0x…: the field starts filled and the check runs at once.
  const [input, setInput] = useState(() => new URLSearchParams(location.search).get("address") ?? "");
  const field = useRef<HTMLInputElement>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);

  const start = (address: string) => {
    run.current?.abort();
    run.current = new AbortController();
    void runCheck(address, run.current.signal, dispatch);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    dispatch({ type: "submit", input });
    if (isAddress(input)) start(input.trim().toLowerCase());
    else run.current?.abort();
  };
  useEffect(() => {
    if (!input) return;
    dispatch({ type: "submit", input });
    if (isAddress(input)) start(input.trim().toLowerCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, for the address the page was opened with
  }, []);
  const retry = () => {
    if (state.kind !== "error") return;
    dispatch({ type: "retry" });
    start(state.address);
  };
  const invalid = state.kind === "invalid";
  const done = state.kind === "results" ? state : null;
  const summary = done && summarize(done.results);
  const sum = done && copy.summary(summary!, done.results.length, done.found, done.since);
  const sample = <ResultCard r={SAMPLE} sample label={copy.SAMPLE_LABEL} />;

  return (
    <section className="check" aria-labelledby="check-title">
      <h2 id="check-title">Would Talos have saved you?</h2>
      {state.kind === "idle" || invalid || state.kind === "loading" ? (
        <Explainer />
      ) : (
        <details className="check-how">
          <summary>How?</summary>
          <Explainer />
        </details>
      )}
      <form className="check-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="check-address">{copy.LABEL}</label>
          <div className="check-row">
            <input
              id="check-address"
              ref={field}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={copy.PLACEHOLDER}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-invalid={invalid || undefined}
              aria-describedby="check-address-msg"
            />
            <button type="submit" className="cta">
              Check
            </button>
          </div>
          <p id="check-address-msg" className="field-error" aria-live="polite">
            {invalid && (
              <>
                <span className="bang" aria-hidden="true">
                  !
                </span>
                {copy.INVALID}
              </>
            )}
          </p>
        </div>
      </form>
      <p className="sr-status" role="status">
        {status(state)}
      </p>

      {state.kind === "loading" && <Loading s={state} />}
      {sum && (
        <div className="check-results">
          {summary!.checked > 0 && <Score results={done!.results} s={summary!} />}
          <p className="check-headline">{sum.headline}</p>
          {sum.sub && <p className="check-sub">{sum.sub}</p>}
          <p className="caveat check-caveat">{sum.caveat}</p>
          {sum.cap && <p className="aside">{sum.cap}</p>}
          <ChartKey />
          <div className="check-cards">
            {done!.results.map((r, i) =>
              i < FULL ? (
                <ResultCard key={`${r.liq.coin}${r.liq.time}`} r={r} />
              ) : (
                <ResultRow key={`${r.liq.coin}${r.liq.time}`} r={r} />
              ),
            )}
          </div>
        </div>
      )}
      {state.kind === "empty" && (
        <div className="check-results">
          <p className="check-headline">{copy.EMPTY.headline(state.since)}</p>
          <p>{copy.EMPTY.sub}</p>
          <ChartKey />
          <div className="check-cards">{sample}</div>
          <p className="check-actions">
            <button
              type="button"
              className="check-button"
              onClick={() => {
                field.current?.scrollIntoView({ block: "center" });
                field.current?.focus({ preventScroll: true });
              }}
            >
              Try another address
            </button>
            <a className="check-button" href="./#oct10">
              See the full Oct 10 replay
            </a>
          </p>
        </div>
      )}
      {state.kind === "error" && (
        <div className="check-results">
          <p className="check-failed">
            <span className="bang" aria-hidden="true">
              !
            </span>
            {copy.FAILED}
          </p>
          <p className="check-actions">
            <button type="button" className="check-button" onClick={retry}>
              Try again
            </button>
          </p>
          <ChartKey />
          <div className="check-cards">{sample}</div>
        </div>
      )}
      {(state.kind === "results" || state.kind === "empty") && <Next summary={summary} />}
    </section>
  );
}
