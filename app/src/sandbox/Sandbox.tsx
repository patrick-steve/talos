// /sandbox: a judge presses Crash and watches a real devnet rescue arrive event by event, then the cut once the backup
// is spent. Test mode throughout: the position and its cut are simulated, the rescue and the transfer are real
// (docs/sandbox.md). Every number on the page comes from the keeper's stream; when it is offline the page says so.
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ShieldGauge } from "../ShieldGauge";
import { ShieldLogo } from "../ShieldLogo";
import type { GaugeState } from "../gauge";
import "../check/check.css";
import { connect, KEEPER_URL, press } from "./keeper";
import { Moment } from "./Moment";
import { end, initial, reduce, type State } from "./state";
import "./sandbox.css";

type Button = "crash" | "reset";

function gaugeState(s: State): GaugeState {
  if (s.moment && !end(s.moment)) return "acting";
  return s.size < 1 ? "cut" : "watching";
}

function Status({ s, retry }: { s: State; retry: () => void }) {
  if (s.connection === "live")
    return (
      <p className="sandbox-status" data-live>
        Live: streaming from the test keeper.
      </p>
    );
  if (s.connection === "connecting") return <p className="sandbox-status">Connecting to the test keeper…</p>;
  return (
    <div className="sandbox-offline" role="alert">
      <p>
        <span className="bang" aria-hidden="true">
          !
        </span>
        The test keeper isn't answering at <code>{KEEPER_URL}</code>. It may be restarting; your browser keeps trying.
        Nothing on this page is cached or made up, so it stays still until the keeper is back.
      </p>
      <button type="button" className="check-button" onClick={retry}>
        Retry now
      </button>
    </div>
  );
}

export function Sandbox() {
  const [s, dispatch] = useReducer(reduce, undefined, () => initial(Date.now()));
  const [attempt, setAttempt] = useState(0); // Retry opens a fresh stream
  const [busy, setBusy] = useState<Button | null>(null);
  const [failure, setFailure] = useState("");
  const [closed, setClosed] = useState<number | null>(null); // t0 of the moment the visitor closed
  const crash = useRef<HTMLButtonElement>(null);

  useEffect(
    () =>
      connect({
        open: () => dispatch({ kind: "open", at: Date.now() }),
        event: (e) => dispatch({ kind: "event", e }),
        offline: () => dispatch({ kind: "offline" }),
      }),
    [attempt],
  );

  const act = async (what: Button) => {
    setBusy(what);
    setFailure("");
    try {
      await press(what);
      if (what === "reset") dispatch({ kind: "reset" });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const close = useCallback(() => setClosed(s.moment?.t0 ?? null), [s.moment?.t0]);

  const m = s.moment;
  const open = m !== null && m.t0 !== closed;
  // Focus goes back to Crash once the layer is gone and the page is no longer inert.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) crash.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const offline = s.connection !== "live";
  // The second crash is Move 2: once the first rescue has ended, the next alarm meets the spent cap and cuts.
  const again = m !== null && end(m) !== null;
  const buttons = (ref?: typeof crash) => (
    <div className="sandbox-buttons">
      <button type="button" className="cta" ref={ref} disabled={offline || busy !== null} onClick={() => act("crash")}>
        {busy === "crash" ? "Crashing…" : again ? "Crash again" : "Crash the price"}{" "}
        <span className="cta-tag">test</span>
      </button>
      <button type="button" className="check-button" disabled={offline || busy !== null} onClick={() => act("reset")}>
        {busy === "reset" ? "Resetting…" : "Reset"} <span className="cta-tag">test</span>
      </button>
      <p className="field-error" aria-live="polite">
        {failure && (
          <>
            <span className="bang" aria-hidden="true">
              !
            </span>
            The keeper refused: {failure}
          </>
        )}
      </p>
    </div>
  );

  return (
    <>
      <header className="masthead" inert={open}>
        <ShieldLogo size={28} decorative />
        <a className="wordmark" href="/">
          Talos
        </a>
        <p className="test-tag sandbox-mode">Test mode · devnet</p>
      </header>
      <main className="sandbox" inert={open}>
        <section className="sandbox-intro" aria-labelledby="sandbox-title">
          <h1 id="sandbox-title">Crash the price. Watch Talos move.</h1>
          <p className="lead">
            Crash sets a test price just inside the alarm of a simulated SOL long. The keeper then runs the real rescue:
            a Solana devnet transaction, Circle's CCTP V2 burn, and a credit to a Hyperliquid testnet perps balance.
          </p>
          <ol className="sandbox-steps">
            <li>
              <strong>Crash.</strong> Move 1: the backup goes out.
            </li>
            <li>
              <strong>Crash again</strong> after the 30 s cooldown. While the hour's cap lasts, that is another real
              rescue. Once it is spent, Move 2, if the reserve is opted in to the cut: Talos cuts the simulated position
              25%, at most once a minute. Otherwise the page says nothing was sent.
            </li>
            <li>
              <strong>Reset</strong> puts the price, size and liquidation price back. The program's hourly window stays.
            </li>
          </ol>
          <Status s={s} retry={() => setAttempt((a) => a + 1)} />
          {buttons(crash)}
          {m && !open && (
            <button type="button" className="check-button" onClick={() => setClosed(null)}>
              Show the rescue
            </button>
          )}
          <p className="caveat">
            Real: the devnet rescue with its caps and cooldown, Circle's burn and attestation, the testnet credit.
            Simulated: the price, the position, its liquidation price and its cut.
          </p>
        </section>
        <div className="sandbox-gauge">
          {s.price !== undefined && s.liqPx !== undefined ? (
            <ShieldGauge
              value={s.full ? (s.distance ?? 0) / s.full : 0}
              reserve={s.reserve}
              state={gaugeState(s)}
              size={s.size}
              price={s.price}
              liq={s.liqPx}
            />
          ) : (
            <p className="sandbox-status">Waiting for the keeper's first tick.</p>
          )}
        </div>
      </main>
      {open && <Moment key={m.t0} m={m} hlUser={s.hlUser} price={s.price} onClose={close} controls={buttons()} />}
    </>
  );
}
