// /sandbox, the Talos terminal: the test position and its live price, the backup as the program holds it, Crash and
// Reset, and the rescue as it arrives (Solana -> Circle -> Hyperliquid, a stopwatch from the keeper's own stamps, and
// the keeper's log). Test mode throughout: the position and its price are simulated; the rescue, the Solana
// transaction and Circle's transfer are real devnet runs (docs/sandbox.md). Every number comes from the keeper's
// stream; when it is offline the page says so and shows nothing made up.
import { useEffect, useReducer, useState } from "react";
import { connect, KEEPER_URL, press } from "./keeper";
import {
  end,
  initial,
  links,
  reduce,
  stops,
  type Backup,
  type End,
  type LogItem,
  type Moment,
  type State,
  type StopState,
} from "./state";
import "./terminal.css";

type Button = "crash" | "reset";

const CUSHION_FULL = 0.1;
const usd = (x?: number) => (x === undefined ? "–" : `$${x.toFixed(2)}`);
const usdc = (x: number) => `${x.toFixed(2)} USDC`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const clock = (t: number) => new Date(t).toTimeString().slice(0, 8);

const REFUSED = {
  empty: "the vault is empty",
  cap: "the hour's cap is spent",
  lifetime: "this testnet address reached Hyperliquid's lifetime deposit limit",
} as const;

/** The honest last word of a moment. */
function headline(e: End | null, m: Moment): { text: string; tone: string } {
  if (!e && m.confirmed !== undefined)
    return { text: "Sent and burned. Waiting for Circle to forward it to Hyperliquid.", tone: "talos" };
  if (!e) return { text: "Talos is acting.", tone: "talos" };
  if (e.kind === "cut") return { text: `Still open at ${pct(e.size)} of the size.`, tone: "talos" };
  if (e.kind === "credited")
    return {
      text: m.simulated ? "Backup landed. Still in the trade." : "Backup landed. Still in the trade.",
      tone: "ok",
    };
  if (e.kind === "pending") return { text: "Sent and burned. The testnet credit is pending.", tone: "warn" };
  if (e.kind === "refused") return { text: `Not sent: ${REFUSED[e.why]}.`, tone: "warn" };
  if (e.kind === "dry") return { text: "Dry run: the keeper alarmed and sends nothing.", tone: "muted" };
  return { text: `The rescue didn't go out: ${e.why}.`, tone: "warn" };
}

/** Runs on the local clock from the latest step until the moment ends, then holds the last step's own time. Keyed by
 *  the step, so each new step restarts it from that step's own stamp. */
function Stopwatch({ last, frozen }: { last: number; frozen: boolean }) {
  const [base] = useState(() => performance.now() - last);
  const [now, setNow] = useState(() => base + last);
  useEffect(() => {
    if (frozen) return;
    const id = setInterval(() => setNow(performance.now()), 50);
    return () => clearInterval(id);
  }, [frozen]);
  const ms = frozen ? last : Math.max(last, now - base);
  return (
    <span className="tm-time">
      {(ms / 1000).toFixed(2)}
      <small> s since the alarm</small>
    </span>
  );
}

const STOP_TONE: Record<StopState, string> = {
  waiting: "idle",
  sent: "busy",
  confirmed: "done",
  burned: "done",
  credited: "done",
  pending: "warn",
  refused: "no",
  failed: "no",
};

function Rail({ m, hlUser }: { m: Moment; hlUser?: string }) {
  const st = stops(m);
  const l = links(m.sig, hlUser);
  const e = end(m);
  const unsent = e !== null && m.sent === undefined;
  const solana =
    st.solana === "refused"
      ? `Not sent: ${REFUSED[m.refused ?? "cap"]}`
      : st.solana === "failed"
        ? `Not sent: ${m.failed}`
        : st.solana === "waiting"
          ? m.dryRun
            ? "Dry run: nothing sent"
            : "Waiting for the keeper"
          : `${st.solana === "confirmed" ? "Confirmed" : "Sent"}${m.amount ? `, ${usdc(m.amount)}` : ""}`;
  const stopsList = [
    {
      n: "1 · Solana devnet",
      s: st.solana,
      word: solana,
      at: m.confirmed ?? m.sent,
      link: l.solana,
      label: "Solana explorer",
    },
    {
      n: "2 · Circle CCTP V2",
      s: st.circle,
      word: st.circle === "burned" ? "Burned for a fast transfer" : unsent ? "Nothing to burn" : "Waiting for the burn",
      link: l.circle,
      label: "Circle Iris",
    },
    {
      n: "3 · Hyperliquid testnet",
      s: st.hl,
      word:
        st.hl === "credited"
          ? `Credited${m.usdc ? `, ${usdc(m.usdc)}` : ""}`
          : st.hl === "pending"
            ? "Credit pending"
            : unsent
              ? "Nothing to credit"
              : "Waiting for the credit",
      at: m.credited,
      link: m.simulated ? l.circle : st.hl === "credited" || st.hl === "pending" ? l.hl : undefined,
      label: m.simulated ? "Circle's forward" : "Hyperliquid explorer",
      // The keeper waits CREDIT_TIMEOUT_MS (keeper/src/rescue.ts) after the send before it calls the credit pending.
      note: st.hl === "waiting" && m.confirmed !== undefined ? "waiting for Circle's forward to complete" : undefined,
    },
  ];
  return (
    <ol className="tm-rail">
      {stopsList.map((x) => (
        <li key={x.n} className="tm-stop" data-s={x.s === "waiting" && "note" in x && x.note ? "busy" : STOP_TONE[x.s]}>
          <small>{x.n}</small>
          <b>{x.word}</b>
          <span>
            {x.at !== undefined && `+${secs(x.at)}`}
            {"note" in x && x.note}
            {x.link && (
              <a href={x.link} target="_blank" rel="noreferrer">
                {x.label} ↗
              </a>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The live price, the alarm line and the liquidation line over the last ticks; a blue mark where Talos acted. */
function Chart({ s }: { s: State }) {
  const [w, setW] = useState(800);
  const [el, setEl] = useState<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([r]) => setW(Math.max(320, Math.round(r.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const H = 300;
  const marks = s.marks;
  const pxs = [...marks.map((m) => m.px), s.liqPx, s.alarmPrice].filter((v): v is number => v !== undefined);
  const lo0 = Math.min(...pxs);
  const hi0 = Math.max(...pxs);
  const pad = Math.max((hi0 - lo0) * 0.12, 0.5);
  const [lo, hi] = [lo0 - pad, hi0 + pad];
  const y = (p: number) => 16 + ((hi - p) / (hi - lo)) * (H - 40);
  const t1 = marks.at(-1)?.t ?? 0;
  const t0 = t1 - 180_000;
  const x = (t: number) => ((t - t0) / 180_000) * w;
  const d = marks.map((m, i) => `${i ? "L" : "M"}${x(m.t).toFixed(1)},${y(m.px).toFixed(1)}`).join("");
  const last = marks.at(-1);
  const acted = marks.length && s.moment && s.moment.t0 >= t0 ? x(s.moment.t0) : null;
  const ticks = pxs.length ? [...new Set([lo0, (lo0 + hi0) / 2, hi0])] : [];
  return (
    <svg
      ref={setEl}
      className="tm-chart"
      viewBox={`0 0 ${w} ${H}`}
      role="img"
      aria-label={`Mark price ${usd(s.price)}, alarm ${usd(s.alarmPrice)}, liquidation ${usd(s.liqPx)}`}
    >
      {ticks.map((p, i) => (
        <g key={i}>
          <line x1={0} x2={w} y1={y(p)} y2={y(p)} className="tm-gridline" />
          <text x={4} y={y(p) - 6} className="tm-label">
            {usd(p)}
          </text>
        </g>
      ))}
      {s.alarmPrice !== undefined && (
        <line x1={0} x2={w} y1={y(s.alarmPrice)} y2={y(s.alarmPrice)} className="tm-alarm" />
      )}
      {s.liqPx !== undefined && (
        <>
          <line x1={0} x2={w} y1={y(s.liqPx)} y2={y(s.liqPx)} className="tm-liq" />
          <text x={w - 6} y={y(s.liqPx) + 18} textAnchor="end" className="tm-label tm-liq-label">
            liquidation {usd(s.liqPx)}
          </text>
        </>
      )}
      {acted !== null && <line x1={acted} x2={acted} y1={8} y2={H - 24} className="tm-acted" />}
      {d && <path d={d} className="tm-line" />}
      {last && <circle cx={x(last.t)} cy={y(last.px)} r={5} className="tm-dot" />}
      {!marks.length && (
        <text x={w / 2} y={H / 2} textAnchor="middle" className="tm-label">
          Waiting for the keeper's first tick
        </text>
      )}
    </svg>
  );
}

function BackupCard({ b }: { b?: Backup }) {
  return (
    <section className="tm-card" aria-labelledby="tm-backup">
      <div className="tm-card__h">
        <h2 id="tm-backup">Your backup · Solana devnet</h2>
        <span className="tm-chip tm-chip--real">On chain</span>
      </div>
      {!b ? (
        <>
          <div className="tm-backup tm-skeleton" aria-busy="true">
            <div />
            <div />
            <div />
          </div>
          <p className="tm-fine">Waiting for the keeper's reading of your reserve.</p>
        </>
      ) : (
        <div className="tm-backup">
          <div>
            <span>Backup left</span>
            <b>{usdc(b.vault)}</b>
          </div>
          <div>
            <span>Most per rescue</span>
            <b>{usdc(b.maxPerRescue)}</b>
          </div>
          <div>
            <span>This hour, still allowed</span>
            <b>
              {usdc(b.hourlyLeft)} of {usdc(b.maxPerHour)}
            </b>
          </div>
          <div>
            <span>Trim when it can't pay</span>
            <b className={b.shrinkOptIn ? "tm-on" : undefined}>{b.shrinkOptIn ? "On, 25%" : "Off"}</b>
          </div>
          {b.lifetimeLeft !== undefined && (
            <div>
              <span>Testnet can still credit</span>
              <b>{usdc(b.lifetimeLeft)}</b>
            </div>
          )}
          {b.paused && (
            <p className="tm-note">The reserve is paused: the keeper sends nothing until the owner unpauses.</p>
          )}
        </div>
      )}
    </section>
  );
}

function Log({ log }: { log: LogItem[] }) {
  if (!log.length)
    return <p className="tm-empty">The keeper's steps appear here as they happen. Press Crash to start one.</p>;
  return (
    <ol className="tm-log">
      {[...log].reverse().map((i) => {
        const href = i.href;
        return (
          <li key={`${i.first ?? i.t}-${i.k}-${i.text}`} data-tone={i.tone}>
            <span>{clock(i.t)}</span>
            <span className="tm-dt">{i.sinceAlarm !== undefined ? secs(i.sinceAlarm) : ""}</span>
            <span>
              <b>{i.k}</b> {i.text}
              {i.n && i.n > 1 && <span className="tm-n"> ×{i.n}</span>}
            </span>
            {href ? (
              <a href={href} target="_blank" rel="noreferrer">
                {i.link === "solana" ? "Solana" : i.link === "circle" ? "Iris" : "Hyperliquid"} ↗
              </a>
            ) : (
              <span />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Where each step of the loop has run for real, outside this screen too (tasks/marketing/07-from-the-build.md). */
const PROVEN: { step: string; where: string; href?: string }[] = [
  { step: "Solana rescue", where: "devnet, on every Crash here" },
  { step: "Circle burn and forward to Hyperliquid", where: "devnet to Hyperliquid testnet, on every Crash here" },
  {
    step: "USDC credited on Hyperliquid",
    where: "mainnet: 10 USDC from a Solana wallet into a perps balance in 8.5 s",
    href: "https://solscan.io/tx/21euaoadesCNG3a6m1Dx2JgMizossJeGpLVatwf9DZpAGyrcgWQJzNiRFEZzcNcij9fJcqshKRW5aDa5dy4weD6p",
  },
  {
    step: "Agent adds margin, liquidation moves",
    where: "Hyperliquid testnet: 1 USDC on a 10x SOL long moved liquidation from $66.81 to $60.23",
  },
];

function Proven() {
  return (
    <section className="tm-card tm-proven" aria-labelledby="tm-pv">
      <div className="tm-card__h">
        <h2 id="tm-pv">Proven live, step by step</h2>
        <span className="tm-chip tm-chip--real">Real runs</span>
      </div>
      <ul>
        {PROVEN.map((p) => (
          <li key={p.step}>
            <b>{p.step}</b>
            <span>
              {p.where}
              {p.href && (
                <>
                  {" "}
                  <a href={p.href} target="_blank" rel="noreferrer">
                    Solana tx ↗
                  </a>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Terminal() {
  const [s, dispatch] = useReducer(reduce, undefined, () => initial(Date.now()));
  const [attempt, setAttempt] = useState(0); // Retry opens a fresh stream
  const [busy, setBusy] = useState<Button | null>(null);
  const [failure, setFailure] = useState("");

  useEffect(
    () =>
      connect({
        open: () => dispatch({ kind: "open", at: Date.now() }),
        event: (e) => dispatch({ kind: "event", e }),
        offline: () => dispatch({ kind: "offline" }),
      }),
    [attempt],
  );
  useEffect(() => {
    document.title = "Talos terminal";
  }, []);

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

  const m = s.moment;
  const e = m ? end(m) : null;
  const head = m ? headline(e, m) : null;
  const offline = s.connection !== "live";
  const again = m !== null && e !== null;
  const crossed = s.price !== undefined && s.alarmPrice !== undefined && s.price <= s.alarmPrice;
  // The cushion against a fixed 10% from liquidation, so 2% reads as nearly gone however the page was opened.
  const cushion = s.distance === undefined ? 0 : Math.max(0.03, Math.min(1, s.distance / CUSHION_FULL));

  return (
    <div className="tm">
      <header className="tm-nav">
        <div className="tm-pill">
          <a className="tm-logo" href="/">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
              <circle cx="12" cy="12" r="4.2" fill="currentColor" />
            </svg>
            Talos
          </a>
          <nav aria-label="Main">
            <a href="/#story">Story</a>
            <a href="/#moves">How it works</a>
            <a href="/sandbox" aria-current="page">
              Terminal
            </a>
          </nav>
          <span className="tm-conn" data-c={s.connection}>
            <i aria-hidden="true" />
            {s.connection === "live"
              ? "Live · devnet keeper"
              : s.connection === "connecting"
                ? "Connecting…"
                : "Offline · retrying"}
          </span>
        </div>
      </header>

      <main className="tm-wrap">
        <div className="tm-head">
          <div>
            <h1>Talos terminal</h1>
            <p>
              Crash the price of a test position and watch the keeper act. The rescue, the Solana transaction and
              Circle's transfer are real devnet runs; the position, its price and the final testnet credit are
              simulated.
            </p>
          </div>
          <div className="tm-chips">
            <span className="tm-chip tm-chip--sim">Simulated position</span>
            <span className="tm-chip tm-chip--real">Real devnet rescue</span>
            <span className="tm-chip">Hyperliquid testnet</span>
          </div>
        </div>

        {s.connection === "offline" && (
          <div className="tm-offline" role="alert">
            <p>
              The test keeper isn't answering at <code>{KEEPER_URL}</code>. It may be restarting; your browser keeps
              trying. Nothing here is cached or made up, so the page holds still until the keeper is back.
            </p>
            <button type="button" className="tm-btn tm-btn--ghost" onClick={() => setAttempt((n) => n + 1)}>
              Retry now
            </button>
          </div>
        )}

        <div className="tm-grid">
          <section className="tm-card" aria-labelledby="tm-pos">
            <div className="tm-card__h">
              <h2 id="tm-pos">{s.coin ? `${s.coin} perp` : "Perp"} · test position</h2>
              <span className="tm-chip tm-chip--sim">Simulated</span>
            </div>
            <div className="tm-stats">
              <div>
                Mark price<b>{usd(s.price)}</b>
              </div>
              <div>
                Liquidation<b className="tm-red">{usd(s.liqPx)}</b>
              </div>
              <div>
                Alarm at<b>{usd(s.alarmPrice)}</b>
              </div>
              <div>
                Size<b>{pct(s.size)}</b>
              </div>
            </div>
            <div className="tm-health">
              <span>Distance to liquidation</span>
              <span className="tm-bar">
                <i style={{ transform: `scaleX(${cushion})` }} data-low={crossed || cushion < 0.3} />
              </span>
              <span>{s.distance === undefined ? "–" : pct(s.distance)}</span>
            </div>
            <Chart s={s} />
            <ul className="tm-legend" aria-hidden="true">
              <li data-k="mark">Mark price</li>
              <li data-k="alarm">Alarm</li>
              <li data-k="liq">Liquidation</li>
              <li data-k="acted">Talos acted</li>
            </ul>
          </section>

          <aside className="tm-side">
            <BackupCard b={s.backup} />
            <section className="tm-card" aria-labelledby="tm-ctl">
              <div className="tm-card__h">
                <h2 id="tm-ctl">Controls</h2>
                <span className="tm-chip">Test mode</span>
              </div>
              <div className="tm-btns">
                <button
                  type="button"
                  className="tm-btn tm-btn--crash"
                  disabled={offline || busy !== null}
                  onClick={() => act("crash")}
                >
                  {busy === "crash" ? "Crashing…" : again ? "Crash again" : "Crash the price"}
                  <span className="tm-tag">test</span>
                </button>
                <button
                  type="button"
                  className="tm-btn tm-btn--ghost"
                  disabled={offline || busy !== null}
                  onClick={() => act("reset")}
                >
                  {busy === "reset" ? "Resetting…" : "Reset"}
                  <span className="tm-tag">test</span>
                </button>
              </div>
              <p className="tm-error" aria-live="polite">
                {failure && `The keeper refused: ${failure}`}
              </p>
              <p className="tm-fine">
                Crash sets a test price just inside the alarm and the keeper sends the backup. After the 30 s cooldown,
                Crash again: while the hour's cap lasts that is another real rescue; once it is spent, a reserve with
                trims on closes 25% instead, and one without sends nothing and leaves the position as it is. Reset puts
                the price back; it does not refill the hour.
              </p>
            </section>
          </aside>
        </div>

        <p className="tm-sr" role="status">
          {s.log.at(-1) ? `${s.log.at(-1)!.k}: ${s.log.at(-1)!.text}. ` : ""}
          {head && e ? head.text : ""}
        </p>
        <section className="tm-card tm-rescue" aria-labelledby="tm-rs">
          <div className="tm-card__h">
            <h2 id="tm-rs">The rescue · from the keeper's own timestamps</h2>
            <span className="tm-chip">{!m ? "Watching" : e ? "Done" : "Acting"}</span>
          </div>
          {m ? (
            <>
              <Rail m={m} hlUser={s.hlUser} />
              {e && crossed && (
                <p className="tm-hint">
                  The test price is still past the alarm, so the keeper keeps acting: after the cooldown, with the
                  hour's cap spent, it trims 25% a minute. Press Reset to put the price back.
                </p>
              )}
              <div className="tm-watch">
                <Stopwatch key={`${m.t0}-${m.last}`} last={m.last} frozen={e !== null} />
                {head && (
                  <span className="tm-end" data-tone={head.tone}>
                    {head.text}
                  </span>
                )}
              </div>
            </>
          ) : (
            <p className="tm-empty">
              No rescue in view. When the price crosses the alarm, the three stops light up here as each one really
              happens.
            </p>
          )}
          <Log log={s.log} />
        </section>
        <Proven />
      </main>
    </div>
  );
}
