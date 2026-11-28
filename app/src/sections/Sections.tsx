// Scenes 7-12 after the Oct 10 story: the hook resolves into the address check, then how it works, the proof, trust,
// the band to /sandbox, and the close. Each scene plays one entrance as it scrolls in; reduced motion shows its end.
import type { CSSProperties, ReactNode } from "react";
import { summary, totals } from "../../../sim/out/oct10-lanes.json";
import readme from "../../../README.md?raw";
import { Check } from "../check/Check";
import "../check/check.css";
import { ShieldGauge, StateGlyph } from "../ShieldGauge";
import * as copy from "./copy";
import { cutCost, race, snippet } from "./race";
import { useInView } from "./useInView";
import "./sections.css";

const LANES = race(totals);
const COST = cutCost(summary);
const SNIPPET = snippet(readme);
const [noBackup, parked, backupOnly, withCuts] = LANES;

/** Stagger index and, for the race, the bar's length, as CSS custom properties. */
const vars = (v: Record<string, number>) =>
  Object.fromEntries(Object.entries(v).map(([k, x]) => [`--${k}`, x])) as CSSProperties;

type SceneProps = { id: string; className: string; children: ReactNode | ((inView: boolean) => ReactNode) };

function Scene({ id, className, children }: SceneProps) {
  const [ref, inView] = useInView<HTMLElement>();
  return (
    <section
      ref={ref}
      id={id}
      className={`scene ${className}`}
      aria-labelledby={`${id}-title`}
      data-in={inView || undefined}
    >
      {typeof children === "function" ? children(inView) : children}
    </section>
  );
}

function Hook() {
  const { title, sub, yours } = copy.HOOK;
  return (
    <Scene id="yours" className="hook">
      <>
        <h2 id="yours-title" className="hook-title reveal">
          {title}
        </h2>
        <p className="hook-sub reveal" style={vars({ i: 1 })}>
          {sub}
        </p>
        <p className="hook-yours reveal" style={vars({ i: 2 })}>
          {yours}
        </p>
        <Check />
      </>
    </Scene>
  );
}

function How() {
  const { title, intro, stops, cut, why, foot } = copy.HOW;
  const [label, eq, text] = why(parked.lost, backupOnly.lost);
  return (
    <Scene id="how-it-works" className="how">
      <>
        <h2 id="how-it-works-title" className="reveal">
          {title}
        </h2>
        <p className="lead reveal" style={vars({ i: 1 })}>
          {intro}
        </p>
        <ol className="rail">
          {stops.map(([name, body], i) => (
            <li key={name} className="rail-stop" style={vars({ i })}>
              <span className="rail-node" aria-hidden="true" />
              <h3>{name}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
        <div className="rail-cut reveal" style={vars({ i: 4 })}>
          <StateGlyph state="cut" />
          <p>
            <strong>{cut[0]}</strong> {cut[1]}
          </p>
        </div>
        <div className="why">
          <p className="why-label">{label}</p>
          <p className="why-eq reveal" style={vars({ i: 5 })} aria-label={eq.replace("=", "equals")}>
            {eq}
          </p>
          <p className="why-text">{text}</p>
        </div>
        <p className="aside">{foot}</p>
      </>
    </Scene>
  );
}

function Proof() {
  const { title, intro, lost, reading, caveat, reproduce } = copy.PROOF;
  const [first, ...rest] = reading(LANES, COST);
  return (
    <Scene id="oct10" className="proof">
      <>
        <h2 id="oct10-title">{title}</h2>
        <p className="lead">{intro(totals.n)}</p>
        <p className="caveat race-caption">Liquidated, of {totals.n} positions (simulation)</p>
        <ol className="race">
          {LANES.map((l, i) => (
            <li key={l.id} className="lane" data-lost={l.lost > 0 || undefined} style={vars({ i, share: l.share })}>
              <span className="lane-label">{l.label}</span>
              <span className="lane-track" aria-hidden="true">
                <span className="lane-bar" />
              </span>
              <span className="lane-count">
                <StateGlyph state={l.lost > 0 ? "liquidated" : "saved"} />
                <span className="lane-num" aria-hidden="true">
                  {l.lost}
                </span>
                <span className="sr-status">{lost(l)}</span>
              </span>
            </li>
          ))}
        </ol>
        <p className="reading-lead">{first}</p>
        <ul className="readings">
          {rest.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p className="caveat">{caveat}</p>
        <p className="aside">
          Reproduce: <code>{reproduce}</code>
        </p>
        <Measured />
      </>
    </Scene>
  );
}

function Measured() {
  const { title, rows, none } = copy.MEASURED;
  return (
    <div className="measured">
      <h3>{title}</h3>
      <dl>
        {rows(noBackup.lost).map((r) => (
          <div key={r.value} className="measured-row">
            <dt>{r.value}</dt>
            <dd>
              <p>{r.text}</p>
              <p className="caveat">{r.caveat}</p>
              {r.link && (
                <a href={r.link[1]} target="_blank" rel="noreferrer">
                  {r.link[0]}
                </a>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <p className="caveat">{none}</p>
    </div>
  );
}

function Trust() {
  const { title, columns, limits, proof } = copy.TRUST;
  return (
    <Scene id="limits" className="trust">
      <>
        <h2 id="limits-title">{title}</h2>
        <div className="trust-cols">
          {columns.map(([head, items], i) => (
            <div key={head} className="reveal" style={vars({ i })}>
              <h3>{head}</h3>
              <ul>
                {items.map((it) => (
                  <li key={it}>{it}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="limits">
          <h3>The limits, in view</h3>
          {limits.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <a href={copy.SECURITY_MODEL} target="_blank" rel="noreferrer">
            Read the security model
          </a>
        </div>
        <ul className="proof-line">
          {proof.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </>
    </Scene>
  );
}

function Try() {
  const { title, body, caveat } = copy.TRY;
  return (
    <Scene id="test-mode" className="try band">
      {(inView) => (
        <>
          <div className="try-text">
            <p className="test-tag">Test mode · devnet</p>
            <h2 id="test-mode-title">{title}</h2>
            <p>{body}</p>
            <p className="caveat">{caveat}</p>
            <div className="paths">
              <div className="path">
                <p className="path-tag">{copy.PATHS.demo.tag}</p>
                <p>{copy.PATHS.demo.body}</p>
                <a className="cta" href={copy.PATHS.demo.href}>
                  {copy.PATHS.demo.cta}
                </a>
              </div>
              <div className="path">
                <p className="path-tag">{copy.PATHS.use.tag}</p>
                <p>{copy.PATHS.use.body}</p>
                <a className="cta cta-quiet" href={copy.PATHS.use.href}>
                  {copy.PATHS.use.cta}
                </a>
              </div>
            </div>
          </div>
          {/* The gauge mounts in view so its three acting beats play while someone is looking. */}
          <div className="try-gauge" aria-hidden="true">
            {inView && <ShieldGauge value={0.07} reserve={1} state="acting" price={60.42} liq={60} />}
          </div>
        </>
      )}
    </Scene>
  );
}

function Close() {
  const { title, body, caveat } = copy.WALLETS;
  const { tagline, myth, notice, links } = copy.FOOTER;
  return (
    <>
      <Scene id="for-wallets" className="wallets">
        <>
          <h2 id="for-wallets-title">{title}</h2>
          <p>{body}</p>
          <pre className="snippet">
            <code>{SNIPPET}</code>
          </pre>
          <p className="caveat">{caveat}</p>
        </>
      </Scene>
      <Scene id="answers" className="answers">
        <>
          <h2 id="answers-title">Short answers</h2>
          <dl>
            {copy.ANSWERS(parked.lost, totals.n, withCuts.lost).map(([q, a]) => (
              <div key={q}>
                <dt>{q}</dt>
                <dd>{a}</dd>
              </div>
            ))}
          </dl>
        </>
      </Scene>
      <footer className="site-foot">
        <p className="foot-tagline">{tagline}</p>
        <p className="foot-myth">{myth}</p>
        <nav aria-label="Project links">
          {links.map(([text, href]) => (
            <a key={href} href={href} target="_blank" rel="noreferrer">
              {text}
            </a>
          ))}
        </nav>
        <p className="aside">{notice}</p>
      </footer>
    </>
  );
}

export function Sections() {
  return (
    <>
      <Hook />
      <How />
      <Proof />
      <Trust />
      <Try />
      <Close />
    </>
  );
}
