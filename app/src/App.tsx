// The design specimen: tokens, type scale and every gauge state on one page, for review before F-22..F-24 build on them.
import type { GaugeState } from "./gauge";
import { ShieldGauge } from "./ShieldGauge";
import { ShieldLogo } from "./ShieldLogo";

const PALETTE: [group: string, rows: [token: string, means: string, hex: string][]][] = [
  [
    "Ground",
    [
      ["--surface", "The page", "#1e1e1c"],
      ["--raised", "A band that sits forward", "#262624"],
      ["--line", "Ring tracks and borders", "#3f3d38"],
    ],
  ],
  [
    "Sand",
    [
      ["--text", "The words, the price line, the reserve", "#d8cbb3"],
      ["--text-2", "Secondary words", "#aea390"],
      ["--rule", "Faint marks, never text", "#635d51"],
    ],
  ],
  [
    "Signal",
    [
      ["--act", "Talos acted: alarm, backup path, cuts, the button", "#2f6bff"],
      ["--open", "Still open, saved", "#76be86"],
      ["--liq", "Liquidated", "#c87866"],
      ["--fast", "Too fast, the honest limit", "#978e7e"],
    ],
  ],
];

const TYPE: [token: string, sample: string, cls: string][] = [
  ["--step-5 · Gloock", "You were right.", "display"],
  ["--step-4 · Gloock", "Still in the trade when you wake up.", "headline"],
  ["--step-3 · Gloock", "First money. Then size.", "title"],
  ["--step-2 · Gloock", "The alarm price was crossed.", "subtitle"],
  ["--step-1 · Schibsted Grotesk", "Backup USDC waits in your own Solana wallet.", "lead"],
];

const STATES: [GaugeState, number, number][] = [
  ["watching", 0.64, 1],
  ["acting", 0.16, 0.55],
  ["saved", 0.72, 0.2],
  ["liquidated", 0, 0],
];

export function App() {
  return (
    <>
      <header className="masthead">
        <ShieldLogo size={36} decorative />
        <span className="wordmark">Talos</span>
        <span className="masthead-note">Design specimen</span>
      </header>

      <main>
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <h1 id="hero-title">Smaller, not zero.</h1>
            <p className="lead">
              One round shield is the logo, the gauge and the loading state. This page holds the colours, the type and
              the four gauge states that the landing, the address check and the sandbox are built from.
            </p>
            <button type="button" className="cta">
              Would Talos have saved you?
            </button>
            <p className="aside">Blue appears only where Talos does something. Here, the button and the pulse.</p>
          </div>
          <div className="hero-gauge">
            <ShieldGauge value={0.16} reserve={0.55} state="acting" />
          </div>
        </section>

        <section aria-labelledby="colour-title">
          <h2 id="colour-title">Colour carries meaning</h2>
          <div className="palette">
            {PALETTE.map(([group, rows]) => (
              <div key={group} className="palette-group">
                <h3>{group}</h3>
                <ul>
                  {rows.map(([token, means, hex]) => (
                    <li key={token}>
                      <span className="swatch" style={{ background: `var(${token})` }} />
                      <code>{token}</code>
                      <span className="means">{means}</span>
                      <code className="hex">{hex}</code>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="type-title">
          <h2 id="type-title">Type</h2>
          <dl className="type-scale">
            {TYPE.map(([token, sample, cls]) => (
              <div key={token}>
                <dt>{token}</dt>
                <dd className={cls}>{sample}</dd>
              </div>
            ))}
            <div>
              <dt>--step-0 · Schibsted Grotesk</dt>
              <dd className="body">
                Talos keeps a trader&apos;s backup USDC in their own wallet. When the position nears liquidation and a
                fresh on-chain price proves the alarm was crossed, it sends the backup to their margin. If the crash
                outlasts it, Talos cuts the trade by a quarter instead of letting it die. What it can&apos;t do sits
                next to what it can.
              </dd>
            </div>
            <div>
              <dt>--font-mono · JetBrains Mono</dt>
              <dd className="numbers">
                <span>21:12:29 alarm</span>
                <span>21:12:41 backup landed</span>
                <span>$196.55 → $208.69</span>
                <span>0x4b4d…483e</span>
              </dd>
            </div>
          </dl>
        </section>

        <section className="band" aria-labelledby="gauge-title">
          <h2 id="gauge-title">The gauge</h2>
          <p className="body">
            Rim: reserve left. Inner ring: distance to liquidation, which sits at the index mark. Each state carries a
            word and a glyph; with reduced motion the blue pulse is a still ring.
          </p>
          <div className="states">
            {STATES.map(([state, value, reserve]) => (
              <ShieldGauge key={state} state={state} value={value} reserve={reserve} />
            ))}
          </div>
        </section>
      </main>

      <footer className="colophon">
        <ShieldLogo size={20} decorative />
        <span>Talos, the bronze guardian of Crete.</span>
      </footer>
    </>
  );
}
