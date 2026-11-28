// /dashboard: the trader's protected positions. One card per reserve (the backup and its limits from Solana, the
// position and the rescue log live from the keeper), the owner's withdraw and pause, and the sweep that brings USDC
// back from Hyperliquid after a position closes. Every number comes from the chain or the keeper, never made up.
import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { connectEvm, plainError, safeIcon, sweepToSolana, watchWallets, withdrawable } from "../hl/index.js";
import type { Discovered, EvmWallet } from "../hl/index.js";
import { Log } from "../sandbox/Log.js";
import { Nav } from "../onboard/Nav.js";
import {
  ConnectSolana,
  capsFor,
  mintFor,
  useOwnerActions,
  useReserves,
  useSolanaOwner,
  useTalosConfig,
  type ReserveView,
  type TalosConfig,
} from "../onboard/solana-port.js";
import { useLive } from "./live.js";
import {
  allOf,
  freshTick,
  hlExplorer,
  MAX_STREAM_RESERVES,
  onlineState,
  parseSweep,
  parseUpTo,
  solscan,
  sweepBlocked,
  type Badge,
  type ReserveLive,
} from "./model.js";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const usdc = (x: number) => `${x.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`;
const px = (x?: number) => (x === undefined ? "–" : x.toLocaleString("en-US", { maximumSignificantDigits: 6 }));
const pct = (x?: number) => (x === undefined ? "–" : `${(x * 100).toFixed(2)}%`);
const units = (x: bigint) => Number(x) / 1e6;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
// The nav pill's dot colours: green live, red offline, grey otherwise (dry run included: it will not act).
const CUSHION_FULL = 0.1; // the meter's full scale: 10% from liquidation, as on /sandbox
const DOT: Record<Badge, string> = { online: "live", offline: "offline", dry: "connecting", waiting: "connecting" };

function Alert({ text, className = "" }: { text: string | null; className?: string }) {
  return text ? (
    <p className={`ob-error ${className}`.trim()} role="alert">
      {text}
    </p>
  ) : null;
}

export function Dashboard() {
  const { config, error: configError } = useTalosConfig();
  const { owner } = useSolanaOwner();
  const { reserves, loading, error, refresh } = useReserves(owner ?? undefined);
  const addresses = reserves.map((r) => r.address.toBase58());
  const { live, health, reconnecting, now } = useLive(addresses, config);

  // A `backup` event with a new vault means a rescue or a deposit moved it: read the chain again.
  const vaults = addresses.map((a) => live[a]?.backup?.vault ?? "").join(",");
  useEffect(() => {
    if (vaults.replace(/,/g, "")) void refresh();
  }, [vaults, refresh]);

  return (
    <div className="tm ob">
      <Nav at="/dashboard" config={config} error={configError} />
      <main className="ob-wrap db-wrap">
        <h1>Your protected positions</h1>
        <p className="ob-lede">The backup on Solana, what the keeper sees, and every rescue step as it happens.</p>
        <Alert text={configError && `Can't load the keeper's settings: ${configError}`} />

        {!owner ? (
          <section className="tm-card ob-card" aria-labelledby="db-connect">
            <h2 id="db-connect">Connect your Solana wallet</h2>
            <p>The wallet that owns your backup reserves. Connecting asks for no signature.</p>
            <ConnectSolana />
          </section>
        ) : error ? (
          <Alert text={`Can't read your reserves: ${error}`} />
        ) : !config || (loading && !reserves.length) ? (
          <p className="ob-muted">Reading your reserves…</p>
        ) : !reserves.length ? (
          <section className="tm-card ob-card" aria-labelledby="db-none">
            <h2 id="db-none">No protected positions yet</h2>
            <p>This wallet holds no Talos reserve. Protect a Hyperliquid position in two signatures.</p>
            <a className="tm-btn ob-primary" href="/app">
              Protect a position
            </a>
          </section>
        ) : (
          <>
            {reconnecting && (
              <p className="ob-muted" role="status">
                Live stream reconnecting…
              </p>
            )}
            {reserves.map((r, i) => {
              const a = r.address.toBase58();
              const on = onlineState(health, a, live[a], now, i < MAX_STREAM_RESERVES);
              const tick = freshTick(live[a], health, now);
              return (
                <ReserveCard key={a} r={r} live={live[a]} on={on} tick={tick} config={config} onChanged={refresh} />
              );
            })}
            <SweepCard key={owner} owner={owner} config={config} />
          </>
        )}
      </main>
    </div>
  );
}

function ReserveCard(p: {
  r: ReserveView;
  live: ReserveLive | undefined;
  on: ReturnType<typeof onlineState>;
  tick: ReturnType<typeof freshTick>;
  config: TalosConfig;
  onChanged: () => Promise<void>;
}) {
  const { r, live, on, config } = p;
  const a = r.address.toBase58();
  const prm = r.account.params;
  const side = prm.side === 1 ? "short" : "long";
  const coin = r.coin ?? "Unknown market";
  const t = p.tick; // only while fresh: a stale tick shows "–", never an old price
  const { withdraw, setPaused, raiseCaps } = useOwnerActions();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const parsed = parseUpTo(amount, r.vaultUsdc);
  const caps = capsFor(prm, r.vaultUnits);
  // raiseCaps refuses a reserve naming another keeper (it can't be changed from here), so say why instead.
  const ourKeeper = prm.keeper.toBase58() === config.keeper;
  const h = `db-${a}`;

  async function act(label: string, fn: () => Promise<string>, ok: string, clearAmount = false) {
    setError(null);
    setDone(null);
    setBusy(label);
    try {
      const sig = await fn();
      setDone({ text: ok, sig });
      if (clearAmount) setAmount("");
      await p.onChanged();
    } catch (e) {
      // The Solana layer already words its errors.
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  // The meter: the distance to liquidation, with the alarm's distance marked on the same scale (alarmCrossed in
  // solana/params.ts, measured at the current mark). Full scale is 10%, or more when the alarm sits further out.
  const alarmGap =
    t?.alarmPrice !== undefined && t.liqPx !== undefined && t.mark
      ? Math.abs(t.alarmPrice - t.liqPx) / t.mark
      : undefined;
  const crossed = t?.distance !== undefined && alarmGap !== undefined && t.distance <= alarmGap;
  const scale = Math.max(CUSHION_FULL, (alarmGap ?? 0) * 1.5);
  const at = (x: number) => `${Math.max(0, Math.min(100, (x / scale) * 100))}%`;
  // Only what the reading shows; whether the keeper sends is the badge's and the log's to say.
  const state = !t
    ? null
    : crossed
      ? r.account.paused
        ? "Past the alarm, and rescues are paused."
        : "Past the alarm."
      : "Clear of the alarm.";

  return (
    <section className="tm-card db-card" aria-labelledby={h}>
      <header className="db-head">
        <h2 id={h}>
          {coin} <span data-side={side}>{side}</span>
        </h2>
        {r.account.paused && <span className="db-badge">Paused</span>}
        <span className="tm-conn db-online" data-c={DOT[on.badge]} aria-live="polite">
          <i aria-hidden="true" />
          {on.text}
        </span>
        <p className="db-ids">
          Hyperliquid{" "}
          <a href={hlExplorer(r.account.hlRecipient, config.testnetHl)} target="_blank" rel="noreferrer">
            {short(r.account.hlRecipient)} ↗
          </a>
          <span aria-hidden="true"> · </span>
          Reserve{" "}
          <a href={solscan("account", a, config.cluster)} target="_blank" rel="noreferrer">
            {short(a)} ↗
          </a>
        </p>
      </header>
      {on.note && <p className="ob-muted db-note">{on.note}</p>}

      <div className="db-panels">
        <section className="db-panel" aria-labelledby={`${h}-pos`}>
          <h3 id={`${h}-pos`}>Position</h3>
          <p className="db-big">
            <b>{pct(t?.distance)}</b>
            <span>to liquidation</span>
          </p>
          <div className="db-meter" data-low={crossed || undefined} aria-hidden="true">
            <i style={{ width: at(t?.distance ?? 0) }} />
            {alarmGap !== undefined && (
              <s style={{ left: at(alarmGap) }}>
                <small>alarm</small>
              </s>
            )}
          </div>
          {state && <p className={crossed ? "db-state ob-warn" : "db-state"}>{state}</p>}
          <dl className="db-stats">
            <div>
              <dt>Mark</dt>
              <dd>{px(t?.mark)}</dd>
            </div>
            <div>
              <dt>Keeper's alarm</dt>
              <dd>{px(t?.alarmPrice)}</dd>
            </div>
            <div>
              <dt>Liquidation</dt>
              <dd className="tm-red">{px(t?.liqPx)}</dd>
            </div>
          </dl>
        </section>

        <section className="db-panel" aria-labelledby={`${h}-bk`}>
          <h3 id={`${h}-bk`}>Backup on Solana</h3>
          <p className="db-big">
            <b>
              {r.vaultUsdc.toLocaleString("en-US", { maximumFractionDigits: 2 })}
              <small> USDC</small>
            </b>
            <span>in your reserve</span>
          </p>
          <dl className="db-rows">
            <div>
              <dt>Per rescue</dt>
              <dd>at most {usdc(units(prm.maxPerRescue))}</dd>
            </div>
            <div>
              <dt>Per hour</dt>
              <dd>
                at most {usdc(units(prm.maxPerHour))}
                {live?.backup && <span className="ob-muted"> · {usdc(live.backup.hourlyLeft)} left</span>}
              </dd>
            </div>
            <div>
              <dt>Trims</dt>
              <dd>{prm.shrinkOptIn ? "on: 25% reduce-only when the backup can't cover it" : "off"}</dd>
            </div>
            <div>
              <dt>Alarm on Solana</dt>
              <dd>{px(Number(prm.alarmPriceE8) / 1e8)}</dd>
            </div>
          </dl>
          {caps && (
            <div className="db-callout">
              <p>
                {prm.maxPerRescue < r.vaultUnits
                  ? `Caps: ${usdc(units(prm.maxPerRescue))} per rescue (backup ${usdc(r.vaultUsdc)}). One rescue sends at most the cap.`
                  : `The hourly cap (${usdc(units(prm.maxPerHour))}) leaves no room for the rescue fee, so one rescue sends less than the whole backup.`}
                {!ourKeeper &&
                  ` This reserve names another keeper (${short(prm.keeper.toBase58())}); change it with npm run reserve first.`}
              </p>
              {ourKeeper && (
                <button
                  type="button"
                  className="tm-btn tm-btn--ghost ob-small"
                  disabled={busy !== null}
                  onClick={() =>
                    void act(
                      "Approve the new caps in your Solana wallet…",
                      () => raiseCaps(r.address),
                      `Caps raised to ${usdc(units(caps.maxPerRescue))} per rescue.`,
                    )
                  }
                >
                  Raise caps to backup
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      <section className="db-log" aria-labelledby={`${h}-log`}>
        <h3 id={`${h}-log`}>Rescue log</h3>
        <Log log={live?.log ?? []} empty="No rescue yet. Each step the keeper takes appears here as it happens." />
      </section>

      <form
        className="db-actions"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed.ok)
            void act(
              "Approve the withdrawal in your Solana wallet…",
              () => withdraw(r.address, parsed.usdc),
              `Withdrew ${parsed.text} USDC to your wallet.`,
              true,
            );
        }}
      >
        <div className="db-field">
          <label htmlFor={`${h}-amt`}>Withdraw (USDC)</label>
          <span className="db-input">
            <input
              id={`${h}-amt`}
              inputMode="decimal"
              placeholder={allOf(r.vaultUsdc)}
              value={amount}
              onChange={(e) => setAmount(e.target.value.trim())}
              aria-describedby={`${h}-hint`}
            />
            <button
              type="button"
              className="db-max"
              disabled={busy !== null || r.vaultUsdc <= 0}
              onClick={() => setAmount(allOf(r.vaultUsdc))}
            >
              Max
            </button>
          </span>
        </div>
        <button type="submit" className="tm-btn ob-primary" disabled={busy !== null || !parsed.ok}>
          Withdraw
        </button>
        <span className="db-gap" />
        <button
          type="button"
          className="tm-btn tm-btn--ghost"
          disabled={busy !== null}
          onClick={() =>
            void act(
              r.account.paused ? "Approve resuming in your Solana wallet…" : "Approve pausing in your Solana wallet…",
              () => setPaused(r.address, !r.account.paused),
              r.account.paused ? "Resumed: the keeper may rescue again." : "Paused: the keeper won't send this backup.",
            )
          }
        >
          {r.account.paused ? "Resume rescues" : "Pause rescues"}
        </button>
        <a className="tm-btn tm-btn--ghost" href="/app">
          Add backup
        </a>
        <p id={`${h}-hint`} className="db-hint ob-muted">
          Back to this wallet. Withdrawals work while the reserve is paused.
          {amount && !parsed.ok && ` ${parsed.why}`}
        </p>
        {busy && <p className="ob-busy db-hint">{busy}</p>}
        {done && (
          <p className="db-ok db-hint" role="status">
            {done.text}{" "}
            <a href={solscan("tx", done.sig, config.cluster)} target="_blank" rel="noreferrer">
              Transaction ↗
            </a>
          </p>
        )}
        <Alert text={error} className="db-hint" />
      </form>
    </section>
  );
}

interface Evm {
  wallet: EvmWallet;
  address: `0x${string}`;
  name: string;
}

/** After closing a position: the trader's own wallet signs the withdrawal from Hyperliquid back to Solana. */
function SweepCard({ owner, config }: { owner: string; config: TalosConfig }) {
  const venue = config.testnetHl ? "testnet" : "mainnet";
  const [wallets, setWallets] = useState<Discovered[] | null>(null);
  const [evm, setEvm] = useState<Evm | null>(null);
  const [free, setFree] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ amount: string; account: string } | null>(null);
  const parsed = parseSweep(amount, free ?? 0);
  const blocked = sweepBlocked(config);

  useEffect(() => watchWallets(setWallets), []);

  async function run(label: string, fn: () => Promise<void>) {
    setError(null);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(plainError(e, venue));
    } finally {
      setBusy(null);
    }
  }

  const read = (address: `0x${string}`) =>
    run("Reading your Hyperliquid balance…", async () => setFree(await withdrawable(address, config.testnetHl)));

  const connect = (d: Discovered) =>
    run(`Connecting ${d.info.name}…`, async () => {
      const c = await connectEvm(d.provider);
      setEvm({ ...c, name: d.info.name });
      setFree(await withdrawable(c.address, config.testnetHl));
    });

  const sweep = () => {
    if (!evm || !parsed.ok || blocked) return;
    const text = parsed.text; // canonical: what the trader signs is exactly what the page shows
    return run(`Approve the withdrawal in ${evm.name}…`, async () => {
      const account = await sweepToSolana(
        evm.wallet,
        { owner: new PublicKey(owner), amount: text, mint: mintFor(config) },
        config.testnetHl,
      );
      setSent({ amount: text, account: account.toBase58() });
      setAmount("");
      setFree(await withdrawable(evm.address, config.testnetHl));
    });
  };

  return (
    <section className="tm-card db-sweep" aria-labelledby="db-sweep">
      <div className="db-sweep__text">
        <h2 id="db-sweep">Bring USDC back to Solana</h2>
        <p>
          After you close a position, move what is left on Hyperliquid {venue} to this Solana wallet. You sign it on
          Hyperliquid yourself: Talos's key can add margin, but it can't withdraw. Circle's relayer usually completes it
          on Solana in about a minute.
        </p>
      </div>
      <div className="db-sweep__act">
        {blocked ? (
          <p className="ob-warn">{blocked}</p>
        ) : !evm ? (
          wallets === null ? (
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
          )
        ) : (
          <form
            className="ob-form"
            onSubmit={(e) => {
              e.preventDefault();
              void sweep();
            }}
          >
            <dl className="ob-facts">
              <dt>From</dt>
              <dd>
                {evm.name} <code>{short(evm.address)}</code>
              </dd>
              <dt>Withdrawable</dt>
              <dd>{free === null ? "–" : usdc(free)}</dd>
              <dt>To</dt>
              <dd>
                your Solana wallet <code>{short(owner)}</code>
              </dd>
            </dl>
            <div className="db-row">
              <label className="ob-field">
                <span>Amount (USDC)</span>
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.trim())}
                  aria-describedby="db-sweep-hint"
                />
              </label>
              <button
                type="button"
                className="tm-btn tm-btn--ghost ob-small"
                disabled={busy !== null || !free}
                onClick={() => free && setAmount(allOf(free))}
              >
                All
              </button>
              <button
                type="button"
                className="tm-btn tm-btn--ghost ob-small"
                disabled={busy !== null}
                onClick={() => read(evm.address)}
              >
                Refresh
              </button>
            </div>
            <p id="db-sweep-hint" className="ob-muted">
              Circle keeps a small fee (0.5 USDC on the withdrawals we checked) and Hyperliquid its own.
              {config.testnetHl && " On testnet Talos has not run this path end to end."}
              {amount && !parsed.ok && ` ${parsed.why}`}
            </p>
            <button type="submit" className="tm-btn ob-primary" disabled={busy !== null || !parsed.ok}>
              Sign in {evm.name}
            </button>
          </form>
        )}
        {busy && <p className="ob-busy">{busy}</p>}
        {sent && (
          <p className="db-ok" role="status">
            Hyperliquid accepted {sent.amount} USDC. It lands in{" "}
            <a href={solscan("account", sent.account, config.cluster)} target="_blank" rel="noreferrer">
              your USDC account ↗
            </a>{" "}
            once Circle's relayer completes it, usually in about a minute.
          </p>
        )}
        <Alert text={error} />
      </div>
    </section>
  );
}
