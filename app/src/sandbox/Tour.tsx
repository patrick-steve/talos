// The 60-second path (F-42), on top of the terminal: connect → protect → crash → dashboard. Connect and protect are
// simulated and say so; Crash is the terminal's real devnet keeper; the last step shows what that crash did as a
// dashboard card, from the same keeper stream. With a real wallet the same steps are /app and /dashboard.
import { useEffect, useState } from "react";
import type { Facts } from "../../../sdk/src/advice.js";
import { Advisor } from "../advisor/Advisor.js";
import { KEEPER_URL } from "./keeper";
import { end, links, REFUSED, type End, type Moment, type State } from "./state";
import { CRASH_WAIT_MS, owns, progress, start, STEPS, type Step, type Tour as T } from "./walk";

const usd = (x?: number) => (x === undefined ? "–" : `$${x.toFixed(2)}`);
const usdc = (x?: number) => (x === undefined ? "–" : `${x.toFixed(2)} USDC`);
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "–");

const TITLE: Record<Step, string> = {
  connect: "Connect",
  advise: "Advise",
  protect: "Protect",
  crash: "Crash",
  dashboard: "Dashboard",
};

interface Props {
  s: State;
  /** The terminal's headline for a moment's end. */
  said: (e: End, m: Moment) => string;
  offline: boolean;
  busy: boolean;
  /** Crash on the keeper, after a Reset when the price is already past the alarm (or no new alarm would open).
   *  Resolves once it went out, rejects with the keeper's words. */
  crash: (resetFirst: boolean) => Promise<void>;
}

/** The chip over the dashboard card: what the crash came to, never "done" for a rescue that sent nothing. */
function chip(e: End | null): { text: string; real: boolean } {
  if (!e) return { text: "Talos is acting", real: false };
  if (e.kind === "credited") return { text: "Backup landed", real: true };
  if (e.kind === "cut") return { text: "Trimmed 25%", real: true };
  if (e.kind === "pending") return { text: "Sent, credit pending", real: true };
  return { text: "Nothing sent", real: false };
}

/** The crash as /dashboard's log shows it: alarm → sent → Solana → Circle → credited, or why nothing went out. */
function Rescue({ m, e, hlUser }: { m: Moment; e: End | null; hlUser?: string }) {
  const l = links(m.sig, hlUser);
  const rows: { k: string; v: string; href?: string }[] = [{ k: "Alarm", v: "price crossed your alarm" }];
  if (m.dryRun && m.sent === undefined) rows.push({ k: "Dry run", v: "the keeper alarmed and sends nothing" });
  if (m.refused) rows.push({ k: "Not sent", v: REFUSED[m.refused] });
  if (m.sent !== undefined) rows.push({ k: "Sent", v: usdc(m.amount) });
  if (m.confirmed !== undefined) rows.push({ k: "Solana", v: "confirmed on devnet", href: l.solana });
  if (m.sig) rows.push({ k: "Circle", v: "burned for a fast transfer", href: l.circle });
  if (m.credited !== undefined)
    rows.push({ k: "Credited", v: `${usdc(m.usdc)}${m.simulated ? " (simulated on testnet)" : ""}` });
  if (m.creditPending) rows.push({ k: "Pending", v: "the testnet credit hasn't arrived" });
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

export function Tour({ s, said, offline, busy, crash }: Props) {
  const [t, setT] = useState<T>(start);
  // The crash's own moment, kept as last seen: the terminal's can be cleared by another viewer's Reset.
  const [mine, setMine] = useState<Moment | null>(null);
  const [failure, setFailure] = useState("");
  const [draft, setDraft] = useState<Facts | null>(null); // the advisor's suggestion, shown on the protect step
  const [waited, setWaited] = useState(false);
  // Follow the moment this crash opened, and only that one (state adjusted while rendering, React's pattern for
  // state derived from props: no effect, no extra render pass).
  if (s.moment && s.moment !== mine && owns(t, s.moment)) {
    setMine(s.moment);
    if (t.opened === undefined) setT({ ...t, opened: s.moment.t0 });
  }
  const e = mine ? end(mine) : null;
  const { active, done } = progress(t, e !== null);
  const b = s.backup;
  const crossed = s.price !== undefined && s.alarmPrice !== undefined && s.price <= s.alarmPrice;

  // No moment within CRASH_WAIT_MS: let the judge press again instead of waiting forever.
  useEffect(() => {
    if (t.pressedAt === undefined || t.opened !== undefined) return;
    const id = setTimeout(() => {
      setT((x) => (x.opened === undefined ? { ...x, pressedAt: undefined } : x));
      setWaited(true);
    }, CRASH_WAIT_MS);
    return () => clearTimeout(id);
  }, [t.pressedAt, t.opened]);

  const goCrash = async () => {
    setFailure("");
    setWaited(false);
    const at = s.seen;
    try {
      // A price already past the alarm opens no new alarm, so put it back first; otherwise leave other viewers be.
      await crash(crossed);
      setT((x) => ({ ...x, pressedAt: at }));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  };

  const waiting = t.pressedAt !== undefined && t.opened === undefined;
  const c = chip(e);
  const status =
    active === null ? `Done. ${c.text}.` : active === "dashboard" ? c.text : waiting ? "Waiting for the alarm." : "";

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
            {done[k] && <span className="tm-sr">, done</span>}
          </li>
        ))}
      </ol>
      <p className="tm-sr" role="status">
        {status}
      </p>

      <div className="tr-panel">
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

        {active === "advise" && (
          <>
            <p>
              Ask the Talos Advisor about the demo account's open position. It reads it, replays it through Oct 10, 2025
              and drafts the protection; you still sign.
            </p>
            {s.price === undefined || s.liqPx === undefined ? (
              <p className="tm-fine">Waiting for the keeper's first price…</p>
            ) : (
              <Advisor
                // The test position is 1 SOL long (keeper config); s.size is what is left of it after trims.
                positions={[{ coin: s.coin ?? "SOL", side: "long", size: s.size, mark: s.price, liqPx: s.liqPx }]}
                keeperUrl={KEEPER_URL}
                onUse={(f) => {
                  setDraft(f);
                  setT((x) => ({ ...x, advised: true }));
                }}
              />
            )}
            <button
              type="button"
              className="tm-btn tm-btn--ghost"
              onClick={() => setT((x) => ({ ...x, advised: true }))}
            >
              Skip
            </button>
          </>
        )}

        {active === "protect" && (
          <>
            <p>
              Connected: demo Solana wallet, Hyperliquid testnet <code>{short(s.hlUser)}</code>. Your open position and
              the protection {draft ? "the advisor drafted" : "Talos sets up"}:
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
                <dd>{usd(draft?.alarmPrice ?? s.alarmPrice)}</dd>
              </div>
              <div>
                <dt>Backup</dt>
                <dd>{usdc(draft?.backupUsdc ?? b?.vault)}</dd>
              </div>
              <div>
                <dt>Most per rescue</dt>
                <dd>{usdc(draft?.maxPerRescue ?? b?.maxPerRescue)}</dd>
              </div>
            </dl>
            <button
              type="button"
              className="tm-btn"
              disabled={offline || !b || s.liqPx === undefined || s.alarmPrice === undefined}
              onClick={() => setT((x) => ({ ...x, protected: true }))}
            >
              Sign and protect
              <span className="tm-tag">simulated</span>
            </button>
            <p className="tm-fine">
              In <a href="/app">/app</a> this is one Solana signature that creates your reserve and deposits the backup.
              Here you borrow our funded devnet test reserve, run by the real keeper
              {draft && b ? `: it holds ${usdc(b.vault)} and sends up to ${usdc(b.maxPerRescue)} per rescue` : ""}.
            </p>
          </>
        )}

        {active === "crash" && (
          <>
            <p>
              Protected. Now crash the price. While the hour's caps allow, the keeper sends a real devnet rescue through
              Circle's CCTP V2; once they're spent, it trims the test position 25% instead.
            </p>
            <button
              type="button"
              className="tm-btn tm-btn--crash"
              disabled={offline || busy || waiting}
              onClick={goCrash}
            >
              {waiting ? "Waiting for the alarm…" : busy ? "Crashing…" : "Crash the price"}
              <span className="tm-tag">live keeper</span>
            </button>
            <p className="tm-error">
              {failure
                ? `The keeper refused: ${failure}`
                : waited
                  ? "No alarm opened. The keeper waits 30 s between rescues; press again."
                  : ""}
            </p>
          </>
        )}

        {(active === "dashboard" || active === null) && mine && (
          <div className="tr-dash">
            <div className="tr-dash__h">
              <b>Your dashboard</b>
              <span className={c.real ? "tm-chip tm-chip--real" : "tm-chip"}>{c.text}</span>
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
            <Rescue m={mine} e={e} hlUser={s.hlUser} />
            {e && <p className="tr-said">{said(e, mine)}</p>}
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
