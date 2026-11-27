// The 60-second path (F-42), on top of the terminal: connect → protect → crash → dashboard. Connect and protect are
// simulated and say so; Crash is the terminal's real devnet rescue; the last step shows that rescue as a dashboard
// card, from the same keeper stream. With a real wallet the same steps are /app and /dashboard.
import { useState } from "react";
import { links, type End, type Moment, type State } from "./state";
import { progress, start, STEPS, type Step, type Tour as T } from "./walk";

const usd = (x?: number) => (x === undefined ? "–" : `$${x.toFixed(2)}`);
const usdc = (x?: number) => (x === undefined ? "–" : `${x.toFixed(2)} USDC`);
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "–");

const TITLE: Record<Step, string> = {
  connect: "Connect",
  protect: "Protect",
  crash: "Crash",
  dashboard: "Dashboard",
};

interface Props {
  s: State;
  end: End | null;
  /** The moment's last word, from the terminal's headline. */
  said?: string;
  offline: boolean;
  busy: boolean;
  /** Reset, then Crash, on the keeper: resolves once both went out, rejects with the keeper's words. */
  crash: () => Promise<void>;
}

/** The rescue as /dashboard's log shows it: alarm → sent → Solana → Circle → credited, then the trim if any. */
function Rescue({ m, e, hlUser }: { m: Moment; e: End | null; hlUser?: string }) {
  const l = links(m.sig, hlUser);
  const rows: { k: string; v: string; href?: string }[] = [{ k: "Alarm", v: "price crossed your alarm" }];
  if (m.refused)
    rows.push({ k: "Not sent", v: m.refused === "empty" ? "the backup is empty" : "the hour's cap is spent" });
  if (m.sent !== undefined) rows.push({ k: "Sent", v: usdc(m.amount) });
  if (m.confirmed !== undefined) rows.push({ k: "Solana", v: "confirmed", href: l.solana });
  if (m.sig) rows.push({ k: "Circle", v: "burned for a fast transfer", href: l.circle });
  if (m.credited !== undefined)
    rows.push({ k: "Credited", v: `${usdc(m.usdc)}${m.simulated ? " (simulated on testnet)" : ""}` });
  for (const c of m.cuts) rows.push({ k: "Trimmed", v: `25%, liquidation now ${usd(c.liqPx)}` });
  if (m.failed) rows.push({ k: "Stopped", v: m.failed });
  if (!e) rows.push({ k: "…", v: "next step on its way" });
  return (
    <ol className="tr-log">
      {rows.map((r, i) => (
        <li key={i}>
          <b>{r.k}</b>
          <span>
            {r.v}
            {r.href && (
              <>
                {" "}
                <a href={r.href} target="_blank" rel="noreferrer">
                  ↗
                </a>
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Tour({ s, end: e, said, offline, busy, crash }: Props) {
  const [t, setT] = useState<T>(start);
  const [failure, setFailure] = useState("");
  const m = s.moment;
  const { active, done } = progress(t, m, e !== null);
  const b = s.backup;

  const goCrash = async () => {
    setFailure("");
    try {
      await crash();
      setT((x) => ({ ...x, crashed: true }));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="tm-card tr" aria-labelledby="tr-h">
      <div className="tm-card__h">
        <h2 id="tr-h">Try it in 60 seconds</h2>
        <span className="tm-chip tm-chip--sim">Simulated wallet</span>
      </div>
      <ol className="tr-steps">
        {STEPS.map((k, i) => (
          <li
            key={k}
            data-s={done[k] ? "done" : active === k ? "on" : "off"}
            aria-current={active === k ? "step" : undefined}
          >
            <i aria-hidden="true">{done[k] ? "✓" : i + 1}</i>
            {TITLE[k]}
          </li>
        ))}
      </ol>

      <div className="tr-panel" aria-live="polite">
        {active === "connect" && (
          <>
            <p>
              Connect a Solana wallet and your Hyperliquid account. Here a demo wallet stands in, so you need nothing
              installed.
            </p>
            <button type="button" className="tm-btn" onClick={() => setT((x) => ({ ...x, connected: true }))}>
              Connect demo wallet
              <span className="tm-tag">simulated</span>
            </button>
          </>
        )}

        {active === "protect" && (
          <>
            <p>
              Connected: demo Solana wallet, Hyperliquid testnet <code>{short(s.hlUser)}</code>. Your open position and
              the protection Talos sets up:
            </p>
            <dl className="tr-sum">
              <div>
                <dt>Position</dt>
                <dd>{s.coin ?? "SOL"} long</dd>
              </div>
              <div>
                <dt>Liquidation</dt>
                <dd>{usd(s.liqPx)}</dd>
              </div>
              <div>
                <dt>Alarm</dt>
                <dd>{usd(s.alarmPrice)}</dd>
              </div>
              <div>
                <dt>Backup</dt>
                <dd>{usdc(b?.vault)}</dd>
              </div>
              <div>
                <dt>Most per rescue</dt>
                <dd>{usdc(b?.maxPerRescue)}</dd>
              </div>
            </dl>
            <button
              type="button"
              className="tm-btn"
              disabled={offline || !b}
              onClick={() => setT((x) => ({ ...x, protected: true }))}
            >
              Sign and protect
              <span className="tm-tag">simulated</span>
            </button>
            <p className="tm-fine">
              In <a href="/app">/app</a> this is one Solana signature that creates your reserve and deposits the backup.
              Here you borrow our funded devnet test reserve, so the next step is real.
            </p>
          </>
        )}

        {active === "crash" && (
          <>
            <p>Protected. Now crash the price: the keeper sends a real devnet rescue through Circle's CCTP V2.</p>
            <button
              type="button"
              className="tm-btn tm-btn--crash"
              disabled={offline || busy || t.crashed}
              onClick={goCrash}
            >
              {t.crashed ? "Waiting for the alarm…" : busy ? "Crashing…" : "Crash the price"}
              <span className="tm-tag">real devnet</span>
            </button>
            <p className="tm-error">{failure && `The keeper refused: ${failure}`}</p>
          </>
        )}

        {(active === "dashboard" || active === null) && m && (
          <div className="tr-dash">
            <div className="tr-dash__h">
              <b>Your dashboard</b>
              <span className={e ? "tm-chip tm-chip--real" : "tm-chip"}>{e ? "Rescue done" : "Talos is acting"}</span>
            </div>
            <dl className="tr-sum tr-sum--row">
              <div>
                <dt>Backup left</dt>
                <dd>{usdc(b?.vault)}</dd>
              </div>
              <div>
                <dt>Liquidation</dt>
                <dd>{usd(s.liqPx)}</dd>
              </div>
              <div>
                <dt>Mark</dt>
                <dd>{usd(s.price)}</dd>
              </div>
            </dl>
            <Rescue m={m} e={e} hlUser={s.hlUser} />
            {e && said && <p className="tr-said">{said}</p>}
            {active === null && (
              <p className="tm-fine">
                That's the whole loop. With your own wallet it's <a href="/app">/app</a> then{" "}
                <a href="/dashboard">/dashboard</a>; the full timing and the keeper's log are below.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
