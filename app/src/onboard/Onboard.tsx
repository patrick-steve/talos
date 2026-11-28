// /app, onboarding: connect the Solana wallet that will own the reserve, connect the EVM wallet the trader uses on
// Hyperliquid and approve Talos's agent with it (one signature), then pick an open position, set a backup amount and
// sign one Solana transaction. One primary action per step; the Solana side goes through ./solana-port.
import { useEffect, useState } from "react";
import {
  approvedAlready,
  approveTalos,
  connectEvm,
  needsNewOffer,
  plainError,
  readPositions,
  register,
  requestOffer,
  safeIcon,
  watchWallets,
  type Discovered,
  type EvmWallet,
  type PositionRow,
} from "../hl/index.js";
import { Advisor } from "../advisor/Advisor.js";
import { KEEPER_URL } from "../sandbox/keeper.js";
import { APPROVAL_COPY, MIN_BACKUP_USDC, SIGN_UP_PROGRESS, STEPS } from "./copy.js";
import { nextAction, parseAmount, sessionFor, stepOf, type Session } from "./flow.js";
import { Nav } from "./Nav.js";
import {
  ConnectSolana,
  previewAlarm,
  useProtect,
  useSolanaOwner,
  useTalosConfig,
  type ProtectResult,
  type TalosConfig,
} from "./solana-port.js";

interface Evm {
  wallet: EvmWallet;
  address: `0x${string}`;
  name: string;
}

interface Done extends ProtectResult {
  owner: string; // the Solana wallet that signed it: another wallet never sees this screen
  row: PositionRow;
  amount: number;
  shrink: boolean;
}

const usd = (x: number) => x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const px = (x: number) => x.toLocaleString("en-US", { maximumSignificantDigits: 6 });
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const solscan = (kind: "account" | "tx", id: string, cluster: TalosConfig["cluster"]) =>
  `https://solscan.io/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;

function Steps({ at }: { at: number }) {
  return (
    <ol className="ob-steps" aria-label="Progress">
      {STEPS.map((name, i) => (
        <li
          key={name}
          data-s={i < at ? "done" : i === at ? "now" : "next"}
          aria-current={i === at ? "step" : undefined}
        >
          <span aria-hidden="true">{i < at ? "✓" : i + 1}</span>
          {name}
          {i < at && <span className="tm-sr"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}

function Alert({ text }: { text: string | null }) {
  return text ? (
    <p className="ob-error" role="alert">
      {text}
    </p>
  ) : null;
}

export function Onboard() {
  const { config, error: configError } = useTalosConfig();
  const { owner } = useSolanaOwner();
  const { protect, pending } = useProtect();
  const venue = config?.testnetHl ? "testnet" : "mainnet";

  const [wallets, setWallets] = useState<Discovered[] | null>(null);
  const [evm, setEvm] = useState<Evm | null>(null);
  const [stored, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<PositionRow[] | null>(null);
  const [pick, setPick] = useState<PositionRow | null>(null);
  const [amount, setAmount] = useState("");
  const [shrink, setShrink] = useState(true);
  const [doneAny, setDone] = useState<Done | null>(null);

  useEffect(() => watchWallets(setWallets), []);

  // A sign-up counts only for the wallets it was made with: another Solana owner starts the Hyperliquid step again.
  const session = sessionFor(stored, owner, evm?.address ?? null);
  const done = doneAny && doneAny.owner === owner ? doneAny : null;
  const step = stepOf(owner, session, done !== null);

  // Name the agent as soon as both wallets are known, so its address and expiry show before the wallet prompt.
  useEffect(() => {
    if (!evm || !owner || session) return;
    let live = true;
    requestOffer(KEEPER_URL, evm.address, owner).then(
      (offer) => live && setSession({ owner, hlUser: evm.address, offer, signed: false, registered: false }),
      (e: unknown) => live && setError(plainError(e, venue)),
    );
    return () => {
      live = false;
    };
  }, [evm, owner, session, venue]);

  /** Runs one wallet or network action with a progress line; any failure lands in the step's alert, in plain words. */
  async function run(
    label: string,
    fn: () => Promise<void>,
    explain: (e: unknown) => string = (e) => plainError(e, venue),
  ) {
    setError(null);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }

  const connect = (d: Discovered) =>
    run(`Connecting ${d.info.name}…`, async () => {
      const c = await connectEvm(d.provider);
      setEvm({ ...c, name: d.info.name });
    });

  const markets = (c: TalosConfig) => c.markets.map((m) => m.coin);
  const loadRows = (address: `0x${string}`, c: TalosConfig) =>
    run("Reading your positions…", async () => {
      setRows(await readPositions(address, c.testnetHl, markets(c)));
    });

  /** Signs each offer once: after a signature only /register runs again, and only an offer the keeper calls expired
   *  or out of range is dropped, so the next click names a new agent and asks for a new signature. */
  const approve = () => {
    if (!evm || !owner || !config) return;
    return run(SIGN_UP_PROGRESS.agent, async () => {
      let s = session;
      if (!s) {
        const offer = await requestOffer(KEEPER_URL, evm.address, owner);
        s = { owner, hlUser: evm.address, offer, signed: false, registered: false };
        setSession(s);
      }
      if (!s.signed) {
        // After a reload the page has forgotten the signature, but Hyperliquid has not: don't ask for it twice.
        if (!(await approvedAlready(evm.address, s.offer.agentAddress, config.testnetHl))) {
          setBusy(SIGN_UP_PROGRESS.approve);
          await approveTalos(evm.wallet, s.offer, config.testnetHl);
        }
        s = { ...s, signed: true };
        setSession(s);
      }
      setBusy(SIGN_UP_PROGRESS.register);
      try {
        await register(KEEPER_URL, evm.address, owner, s.offer);
      } catch (e) {
        if (needsNewOffer(e)) setSession(null);
        throw e;
      }
      setBusy("Reading your positions…");
      const found = await readPositions(evm.address, config.testnetHl, markets(config));
      setSession({ ...s, registered: true });
      setRows(found);
    });
  };

  const parsed = parseAmount(amount, MIN_BACKUP_USDC);
  const fund = () => {
    if (!evm || !pick || pick.liqPx === null || !parsed.ok) return;
    if (!session || session.owner !== owner) {
      setError("Your Solana wallet changed since you approved Talos. Approve again for this wallet.");
      setSession(null);
      return;
    }
    const row = pick;
    const liqPx = pick.liqPx;
    const usdc = parsed.usdc;
    return run(
      "Approve the transaction in your Solana wallet…",
      async () => {
        const r = await protect({
          coin: row.coin,
          side: row.side,
          hlUser: evm.address.toLowerCase() as `0x${string}`,
          liqPx,
          mark: row.mark,
          amountUsdc: usdc,
          shrink,
        });
        setDone({ ...r, owner: session.owner, row, amount: usdc, shrink });
        // The Solana layer already words its errors; the Hyperliquid mapper would misread some of them.
      },
      (e) => (e instanceof Error ? e.message : String(e)),
    );
  };

  return (
    <div className="tm ob">
      <Nav at="/app" config={config} error={configError} />

      <main className="ob-wrap">
        <h1>Protect a position</h1>
        <p className="ob-lede">
          Two signatures: one on Hyperliquid to let Talos act for you, one on Solana to fund the backup.
        </p>
        <Steps at={step} />
        <Alert text={configError && `Can't load the keeper's settings: ${configError}`} />

        {step === 0 && (
          <section className="tm-card ob-card" aria-labelledby="ob-s1">
            <h2 id="ob-s1">Connect your Solana wallet</h2>
            <p>It owns the backup reserve. Connecting asks for no signature.</p>
            <ConnectSolana />
          </section>
        )}

        {step === 1 && (
          <section className="tm-card ob-card" aria-labelledby="ob-s2">
            <h2 id="ob-s2">Connect the wallet you trade with</h2>
            {!evm ? (
              <>
                <p>The EVM wallet that holds your Hyperliquid {venue} account.</p>
                {wallets === null ? (
                  <p className="ob-muted">Looking for wallets…</p>
                ) : wallets.length === 0 ? (
                  <p className="ob-muted">
                    No EVM wallet found in this browser. Install MetaMask, Rabby or Phantom, then reload.
                  </p>
                ) : (
                  <div className="ob-wallets">
                    {wallets.map((w) => (
                      <button
                        key={w.info.uuid}
                        type="button"
                        className={`tm-btn ${wallets.length === 1 ? "ob-primary" : "tm-btn--ghost"}`}
                        disabled={busy !== null}
                        onClick={() => connect(w)}
                      >
                        {safeIcon(w.info.icon) && (
                          <img src={safeIcon(w.info.icon) ?? undefined} alt="" width={20} height={20} />
                        )}
                        Connect {w.info.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="ob-who">
                  <span className="ob-muted">{evm.name}</span> <code>{short(evm.address)}</code>
                </p>
                <p className="ob-copy">{APPROVAL_COPY}</p>
                {session ? (
                  <dl className="ob-facts" aria-label="What your wallet will show">
                    <dt>Talos key</dt>
                    <dd>
                      <code title={session.offer.agentAddress}>{short(session.offer.agentAddress)}</code>
                    </dd>
                    <dt>Expires</dt>
                    <dd>{day(session.offer.validUntil)}</dd>
                  </dl>
                ) : (
                  !error && <p className="ob-muted">Naming your Talos key…</p>
                )}
                <button
                  type="button"
                  className="tm-btn ob-primary"
                  disabled={busy !== null || !config}
                  onClick={approve}
                >
                  {nextAction(session) === "register" ? "Check the approval again" : `Approve Talos in ${evm.name}`}
                </button>
              </>
            )}
            {busy && <p className="ob-busy">{busy}</p>}
            <Alert text={error} />
          </section>
        )}

        {step === 2 && evm && config && (
          <section className="tm-card ob-card" aria-labelledby="ob-s3">
            <h2 id="ob-s3">Pick a position to protect</h2>
            {rows === null ? (
              <p className="ob-muted">Reading your positions…</p>
            ) : rows.length === 0 ? (
              <p className="ob-muted">
                No open perps positions on Hyperliquid {venue} for <code>{short(evm.address)}</code>. Open one, then
                refresh.
              </p>
            ) : (
              <div className="ob-table-wrap">
                <table className="ob-table">
                  <thead>
                    <tr>
                      <th scope="col">Market</th>
                      <th scope="col">Side</th>
                      <th scope="col">Leverage</th>
                      <th scope="col">Size</th>
                      <th scope="col">Liq. price</th>
                      <th scope="col">
                        <span className="tm-sr">Action</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.coin} data-picked={pick?.coin === r.coin || undefined}>
                        <th scope="row">{r.coin}</th>
                        <td data-side={r.side}>{r.side}</td>
                        <td>
                          {r.leverage}x <span className="ob-muted">{r.margin === "isolated" ? "iso" : "cross"}</span>
                        </td>
                        <td>{usd(r.sizeUsd)}</td>
                        <td>{r.liqPx === null ? "–" : px(r.liqPx)}</td>
                        <td>
                          {r.status === "ok" ? (
                            <button
                              type="button"
                              className="tm-btn tm-btn--ghost ob-small"
                              aria-pressed={pick?.coin === r.coin}
                              onClick={() => setPick(r)}
                            >
                              Protect
                            </button>
                          ) : (
                            <span className="ob-muted">
                              {r.status === "unsupported" ? "not supported yet" : "no liquidation price"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {rows && rows.length > 0 && (
              <Advisor
                positions={rows.flatMap((r) =>
                  r.status === "ok" && r.liqPx !== null
                    ? [{ coin: r.coin, side: r.side, size: r.size, mark: r.mark, liqPx: r.liqPx }]
                    : [],
                )}
                keeperUrl={KEEPER_URL}
                onUse={(f) => {
                  // Fills the form below and nothing else: the alarm and caps it shows are the ones fund() signs.
                  const r = rows.find((x) => `${x.coin}-${x.side}` === f.id);
                  if (!r) return;
                  setPick(r);
                  setAmount(String(f.backupUsdc));
                  setShrink(true);
                }}
              />
            )}
            {!pick && (
              <button
                type="button"
                className="tm-btn tm-btn--ghost ob-small"
                disabled={busy !== null}
                onClick={() => loadRows(evm.address, config)}
              >
                Refresh
              </button>
            )}

            {pick && (
              <form
                className="ob-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  fund();
                }}
              >
                <h3>
                  {pick.coin} {pick.side} · liquidation at {pick.liqPx === null ? "–" : px(pick.liqPx)}
                </h3>
                <label className="ob-field">
                  <span>Backup (USDC)</span>
                  <input
                    inputMode="decimal"
                    placeholder="100"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.trim())}
                    aria-describedby="ob-amount-hint"
                  />
                </label>
                <p id="ob-amount-hint" className="ob-muted">
                  Moved from your Solana wallet into a reserve. Only you can withdraw it; Talos can only send it to your
                  own Hyperliquid account. At least {MIN_BACKUP_USDC} USDC.
                </p>
                <label className="ob-toggle">
                  <input type="checkbox" checked={shrink} onChange={(e) => setShrink(e.target.checked)} />
                  <span>
                    Trim when the backup can't cover it
                    <small className="ob-muted">
                      If the reserve can't pay, Talos cuts the position by 25% (reduce-only) to keep it open.
                    </small>
                  </span>
                </label>
                {pick.liqPx !== null &&
                  previewAlarm({ coin: pick.coin, side: pick.side, liqPx: pick.liqPx, mark: pick.mark })
                    .alarmCrossed && (
                    <p className="ob-warn" role="alert">
                      For a new reserve, this position is already inside the alarm zone, so the keeper will send the
                      backup as soon as the reserve opens.
                    </p>
                  )}
                <button type="submit" className="tm-btn ob-primary" disabled={busy !== null || pending || !parsed.ok}>
                  Fund the backup on Solana
                </button>
                {!parsed.ok && <p className="ob-muted">{parsed.why}</p>}
              </form>
            )}
            {busy && <p className="ob-busy">{busy}</p>}
            <Alert text={error} />
          </section>
        )}

        {step === 3 && done && config && (
          <section className="tm-card ob-card" aria-labelledby="ob-done">
            <h2 id="ob-done">Protected</h2>
            <p>
              {done.created
                ? `Your ${done.row.coin} ${done.row.side} has a ${done.amount} USDC backup${done.shrink ? ", with trims on" : ""}.`
                : `Added ${done.amount} USDC to your ${done.row.coin} ${done.row.side} backup (its trim setting is unchanged).`}
              {done.unpaused && " The reserve was paused; this resumed it."}
              {done.alarmMoved && " Its alarm moved closer to the price."}
              {done.capsRaised && ` Caps raised to ${done.capsRaised.to} USDC per rescue.`}{" "}
              {done.alarmCrossed
                ? "The position is already inside the alarm zone, so the keeper may send the backup now."
                : "The keeper picks it up within a minute."}
            </p>
            <dl className="ob-facts">
              <dt>Reserve</dt>
              <dd>
                <a href={solscan("account", done.reserve, config.cluster)} target="_blank" rel="noreferrer">
                  {short(done.reserve)}
                </a>
              </dd>
              <dt>Transaction</dt>
              <dd>
                <a href={solscan("tx", done.sig, config.cluster)} target="_blank" rel="noreferrer">
                  {short(done.sig)}
                </a>
              </dd>
            </dl>
            <a className="tm-btn ob-primary" href="/dashboard">
              Open your dashboard
            </a>
          </section>
        )}
      </main>
    </div>
  );
}
