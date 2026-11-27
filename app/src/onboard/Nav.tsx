// The nav pill of /app and /dashboard: logo, links, and the keeper's venue (or why it is not reachable).
import type { TalosConfig } from "./solana-port.js";

const LINKS = [
  { href: "/#moves", label: "How it works" },
  { href: "/sandbox", label: "Terminal" },
  { href: "/app", label: "Protect" },
  { href: "/dashboard", label: "Dashboard" },
] as const;

export function Nav({
  at,
  config,
  error,
}: {
  at: "/app" | "/dashboard";
  config: TalosConfig | null;
  error: string | null;
}) {
  const venue = config?.testnetHl ? "testnet" : "mainnet";
  return (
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
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} aria-current={l.href === at ? "page" : undefined}>
              {l.label}
            </a>
          ))}
        </nav>
        <span className="tm-conn" data-c={config ? "live" : error ? "offline" : "connecting"}>
          <i aria-hidden="true" />
          {config ? (
            <>
              <span className="ob-net-long">Hyperliquid </span>
              <span className="ob-net-mid">{venue} · </span>
              <span className="ob-net-long">Solana </span>
              {config.cluster}
            </>
          ) : error ? (
            "Keeper offline"
          ) : (
            "Connecting…"
          )}
        </span>
      </div>
    </header>
  );
}
