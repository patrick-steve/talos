// The design specimen: tokens, type, the chart layer, every gauge state, the field and the logo sizes on one page, for
// review before F-22..F-24 build on them.
import type { Lane, Marks, Point } from "./chart";
import type { GaugeState } from "./gauge";
import { PriceChart } from "./PriceChart";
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
      ["--field-border", "An input's edge, 3:1 on both grounds", "#7a7467"],
    ],
  ],
  [
    "Signal",
    [
      ["--act", "Talos acted: alarm, backup path, cuts, the button", "#2f6bff"],
      ["--open", "Still open, saved", "#76be86"],
      ["--liq", "Liquidated", "#c87866"],
      ["--fast", "Too fast, the honest limit", "#978e7e"],
      ["--error", "Your input needs fixing, never liquidated", "#d4bd67"],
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

// [state, distance, reserve, size]: the story's outcome set.
const STATES: [GaugeState, number, number, number][] = [
  ["watching", 0.64, 1, 1],
  ["acting", 0.16, 0.55, 1],
  ["cut", 0.12, 0, 0.75],
  ["tooFast", 0, 1, 1],
  ["unknown", 0, 0, 1],
  ["saved", 0.16, 0, 0.18],
  ["liquidated", 0, 0, 0],
];

// Sample marks, hand-written after Oct 10 2025 Act 1 (sim/out/oct10-lanes.json): SOL 10x long from 21:00 UTC, alarm
// 21:12:29, backup landed 21:12:41 and the liq line slid $181 -> $141; without it, liquidated 21:14:21.
const T0 = 1760130000; // 2025-10-10 21:00:00 UTC
const [ALARM, LANDED, END] = [T0 + 749, T0 + 761, T0 + 1200];
const ACT1: Point[] = [
  [0, 196.55],
  [120, 195.2],
  [240, 193.4],
  [360, 191],
  [480, 188.6],
  [600, 186.1],
  [720, 184.6],
  [749, 184],
  [780, 183.1],
  [840, 182],
  [861, 181],
  [900, 176.3],
  [960, 172.1],
  [1020, 177.4],
  [1080, 185.9],
  [1200, 194.2],
].map(([dt, price]) => ({ t: T0 + dt, price }));
const level = (price: number, from: number, to: number): Point[] => [
  { t: from, price },
  { t: to, price },
];
const MARKS: Marks = {
  liq: [
    { t: T0, price: 181 },
    { t: LANDED, price: 141 },
  ],
  alarm: ALARM,
  backup: { from: ALARM, to: LANDED },
  end: { t: END, kind: "open", note: "full size" },
};
// Three lanes on one price line, each drawn as its liquidation line; the cuts are placed for show.
const LANES: Lane[] = [
  { id: "none", label: "No backup", points: level(181, T0, T0 + 861), end: { t: T0 + 861, kind: "liquidated" } },
  {
    id: "parked",
    label: "3x parked margin",
    points: level(172.5, T0, T0 + 950),
    end: { t: T0 + 950, kind: "liquidated" },
  },
  {
    id: "talos",
    label: "Talos",
    points: [...level(181, T0, LANDED), ...level(141, LANDED, END)],
    end: { t: END, kind: "open", note: "18% of the size" },
  },
];
const LANE_MARKS: Marks = { liq: [], cuts: [T0 + 870, T0 + 930, T0 + 990] };

const FIELDS: [state: string, value: string, error?: string][] = [
  ["rest", ""],
  ["focus", ""],
  ["filled", "0x4b4d07a1e9c5f3b2d8a6c4e2f0b9d7c5a3e1483e"],
  ["error", "0x4b4d07", "Not a full address: 42 characters, starting 0x."],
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
              One round shield is the logo, the gauge and the loading state. This page holds the colours, the type, the
              chart, the seven gauge states and the field that the landing, the address check and the sandbox are built
              from.
            </p>
            <button type="button" className="cta">
              Would Talos have saved you?
            </button>
            <p className="aside">
              Blue appears only where Talos does something. Here, the button and the pulse, which beats three times and
              then rests as a ring.
            </p>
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
            <div>
              <dt>.caveat · JetBrains Mono, --step-0</dt>
              <dd className="numbers">
                <span>
                  +$62 <span className="caveat">our arithmetic</span>
                </span>
                <span>
                  84 = 84 <span className="caveat">n = 1</span>
                </span>
              </dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="chart-title">
          <h2 id="chart-title">The chart</h2>
          <p className="body">
            The story&apos;s instrument. A sand price line, a dashed sand liquidation line that slides when the backup
            lands, and blue only where Talos acted: the alarm dot, the backup path and the cuts. Lanes differ by dash
            and label. Times are UTC, in mono.
          </p>
          <div className="charts">
            <div>
              <h3>
                Act 1, Oct 10 · <span className="caveat">sample marks</span>
              </h3>
              <PriceChart width={640} height={280} points={ACT1} marks={MARKS} />
            </div>
            <div>
              <h3>
                Three lanes, one price · <span className="caveat">simulation, drawn to 75%</span>
              </h3>
              {/* Mid-scroll on purpose: with reduced motion the same chart shows its end frame. */}
              <PriceChart width={640} height={280} points={ACT1} marks={LANE_MARKS} lanes={LANES} progress={0.75} />
            </div>
          </div>
        </section>

        <section className="band" aria-labelledby="gauge-title">
          <h2 id="gauge-title">The gauge</h2>
          <p className="body">
            Rim: reserve left. Inner ring: distance to liquidation, which sits at the index mark. Centre: the position
            left, by area, so 18% of the size looks like 18%. Each state carries a word and a glyph.
          </p>
          <div className="states">
            {STATES.map(([state, value, reserve, size]) => (
              <ShieldGauge
                key={state}
                state={state}
                value={value}
                reserve={reserve}
                size={size}
                {...(state === "saved" ? { price: 210, liq: 181 } : {})}
              />
            ))}
          </div>
        </section>

        <section aria-labelledby="field-title">
          <h2 id="field-title">The field</h2>
          <p className="body">
            Scene 7&apos;s address input. The edge is 3:1 on both grounds, focus is a sand ring, and an error is ochre
            with a glyph and a word, so it never reads as liquidated. The error line is a polite live region.
          </p>
          <div className="fields">
            {FIELDS.map(([state, value, error]) => (
              <div key={state} className="field">
                <label htmlFor={`addr-${state}`}>Your address · {state}</label>
                <input
                  id={`addr-${state}`}
                  className={state === "focus" ? "is-focus" : undefined}
                  defaultValue={value}
                  placeholder="0x… your perps address"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={`addr-${state}-msg`}
                />
                <p id={`addr-${state}-msg`} className="field-error" aria-live="polite">
                  {error && (
                    <>
                      <span className="bang" aria-hidden="true">
                        !
                      </span>
                      {error}
                    </>
                  )}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="band" aria-labelledby="logo-title">
          <h2 id="logo-title">The mark, small</h2>
          <p className="body">
            At 24px and below the shield opens 40°, drops its inner ring and grows its index mark, so the tab icon reads
            as a shield and not a target.
          </p>
          <div className="logos">
            {[16, 24, 36].map((px) => (
              <figure key={px}>
                <ShieldLogo size={px} decorative />
                <figcaption>
                  <code>{px}px</code>
                </figcaption>
              </figure>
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
