# F-21: Frontend shell

**Task:** B-30 (frontend foundation) · **Depends on:** F-00..F-19 (main) · **PR:** <#, filled at ship>

## What it is

The base of the Talos web app in `app/`: a Vite + React 19 + TypeScript project, one OKLCH token file for the approved
charcoal / sand / blue / green / red palette, the three-family type system, and the one shape the brand is built on: a
round Greek shield that is both the logo (`<ShieldLogo/>`) and the instrument (`<ShieldGauge/>`). The only page is a
design specimen that shows the tokens, the type scale and every gauge state, so reviewers can judge the system before
the landing is built on it.

## Why the system needs it

F-22 (landing story), F-23 (address check) and F-24 (sandbox page) all draw the same colours, type and gauge. Without
one reviewed foundation each would invent its own, colour meanings would drift (blue must always mean "Talos acted",
green "still open", red "liquidated"), and contrast on charcoal would go unchecked. Users: judges (first look at the
brand), the three follow-up features, and reviewers (the specimen and screenshots).

## Scope

**In:**

- `docs/design/`: copies of `PRODUCT.md`, `landing-brief.md`, `landing-story.md` from `tasks/design/` (Prettier-formatted,
  wording unchanged), and `DESIGN.md` in the Google Stitch shape (YAML tokens + Overview, Colors, Typography, Elevation,
  Components, Do's and Don'ts), describing what is implemented, not what is planned. Linked from `docs/README.md`.
- `app/`: own `package.json` + `package-lock.json` (Node 24, installed in WSL), `vite.config.ts`, `tsconfig.json`
  (strict, `moduleResolution: bundler`, `jsx: react-jsx`), `index.html`, `src/main.tsx`, `src/App.tsx`.
- `app/src/tokens.css`: every colour as an OKLCH custom property, plus type scale, spacing, radius, motion durations.
  Roles: ground ramp from charcoal `#1e1e1c` (`--surface`, `--raised`, `--line`); sand ramp from `#d8cbb3`
  (`--text`, `--text-2`, `--rule`); `--act` electric blue `#2f6bff` (CTAs, alarm, backup path, cuts); `--open` green
  (still open / saved); `--liq` muted brick (liquidated); `--fast` dim sand (too fast). No `#000` / `#fff`.
- Type: self-hosted via `@fontsource` packages (woff2, latin subset, `font-display: swap`). Proposed, checked against
  impeccable's reflex-reject list: **Gloock** (sharp high-contrast serif, headlines), **Schibsted Grotesk** (body),
  **JetBrains Mono** with `tabular-nums` (every number, time, address). Scale ratio 1.25 (major third) or more; body
  measure `max-width: 68ch`. The builder may swap a family after the impeccable selection procedure; DESIGN.md records
  the final pick and why.
- `app/src/ShieldLogo.tsx`: inline SVG round shield (rim, inner ring, one central boss), sand on charcoal, `currentColor`,
  `role="img"` + `<title>Talos</title>`. No marble, columns, meanders or statues.
- `app/src/ShieldGauge.tsx` `<ShieldGauge value reserve state/>`: the same circle. Inner ring = distance to liquidation
  (`value` 0..1), outer sand ring = reserve left (`reserve` 0..1), `state`: `watching` | `acting` (blue pulse) | `saved`
  (green) | `liquidated` (red). Each state shows a word and an icon, never colour alone; `role="img"` with an
  `aria-label` like "Talos gauge: 40% from liquidation, reserve 75%, Talos acting". Under `prefers-reduced-motion` the
  pulse is replaced by a static blue ring.
- `app/src/gauge.ts`: pure, DOM-free helpers (clamp, arc length for a 0..1 value, the aria label) so they are unit-tested.
- Specimen `App`: palette swatches with token names, type scale lines, the logo, all four gauge states side by side.
- Root: `app:dev`, `app:build`, `app:lint` scripts; `npm run check` also runs `app:lint` and `app:build`; root ESLint and
  Prettier ignore `app/dist/` and `app/package-lock.json`; `app/eslint.config.js` extends the root config and adds
  `eslint-plugin-react-hooks` (recommended) and browser globals.
- CI: an `app` job (`npm ci` at root for the shared ESLint config, `npm ci` in `app/`, lint, typecheck, build).
- Tests: `tests/unit/app-contrast.test.ts`, `tests/unit/app-gauge.test.ts`.
- Screenshots of the specimen at 1440x900 and 390x844 (Playwright, against `vite preview` in WSL) in
  `docs/design/screenshots/`, checked against the impeccable slop test and attached to the PR.

**Out (and where it goes instead):**

- The landing scroll story and its Oct 10 chart: F-22.
- "Would Talos have saved you?" input, results and their states: F-23.
- Sections 7-12, the sandbox page, routing, serving from the server: F-24.
- Wallet connect / agent approval (rest of B-30), dashboard (B-32): later features.
- Favicon / OG image from the shield: with F-24 when the page is served.
- `keeper/` and `docs/sandbox.md`: F-20 is changing them in parallel; untouched here.

## Design

Files after this PR: `app/{package.json,package-lock.json,index.html,vite.config.ts,tsconfig.json,eslint.config.js}`,
`app/src/{main.tsx,App.tsx,app.css,tokens.css,gauge.ts,ShieldLogo.tsx,ShieldGauge.tsx}`,
`docs/design/{PRODUCT.md,landing-brief.md,landing-story.md,DESIGN.md,screenshots/*.png}`, the two tests, edits to
`package.json`, `eslint.config.js`, `.prettierignore`, `.github/workflows/ci.yml`, `docs/README.md`, this PRD.

- Sources: palette roles from `tasks/marketing/09-landing-v2.md` §5 and `landing-brief.md` §3; story colour roles from
  `landing-story.md`; principles and a11y from `PRODUCT.md`; laws from impeccable `SKILL.md`, `brand.md`,
  `typography.md`, `color-and-contrast.md`, `motion-design.md`.
- Contrast test: reads `app/src/tokens.css`, parses each `--name: oklch(L C H)`, converts OKLCH → OKLab → linear sRGB
  ([Ottosson's matrices](https://bottosson.github.io/posts/oklab/)), clamps to gamut, computes WCAG 2.x relative
  luminance and ratio ([WCAG 2.2 §1.4.3, 1.4.11](https://www.w3.org/TR/WCAG22/#contrast-minimum)). A table in the test
  lists every pair the app uses (text / text-2 / act / open / liq / fast on surface and raised; act-button text on act)
  with its threshold: 4.5 for body text, 3 for large text and UI marks. The hex anchors are checked to round-trip.
- Gauge geometry: SVG `viewBox 0 0 200 200`; rings as `stroke-dasharray` on circles so a 0..1 value maps to arc length;
  motion is CSS `@keyframes` on `transform`/`opacity` only, ease-out, durations from tokens.
- The app does not import `@talos/sdk` yet; F-23/F-24 add that.

## Done when

- [ ] Every text/background and status/background pair used by the app meets AA (4.5:1 body, 3:1 large/UI), and no
      token is pure black or white (`tests/unit/app-contrast.test.ts`).
- [ ] The tokens for `--surface`, `--text` and `--act` round-trip to `#1e1e1c`, `#d8cbb3`, `#2f6bff` within 1/255 per
      channel (`tests/unit/app-contrast.test.ts`).
- [ ] Gauge helpers clamp out-of-range `value`/`reserve`, map 0 and 1 to empty and full arcs, and produce an aria label
      that names distance, reserve and the state word for all four states (`tests/unit/app-gauge.test.ts`).
- [ ] `npm run app:lint` and `npm run app:build` (strict `tsc` + `vite build`) pass in WSL and in the CI `app` job.
- [ ] `npm run check` passes, including the app checks.
- [ ] Specimen screenshots at 1440x900 and 390x844 are in `docs/design/screenshots/` with no horizontal scroll at 390,
      and the PR says what the slop test found and what was fixed.
- [ ] `docs/design/DESIGN.md` lists the same token values as `tokens.css` and the final font picks.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, plus `app:lint` and `app:build`. `test:program` and `lint:rust` are run as part of
`npm run check` but this PR touches no program code. Feature-specific: the Playwright screenshots, reviewed by eye.

## Risks and open questions

- Root ESLint config imports from root `node_modules`; the app job must install root deps first (accepted, cheap).
- OKLCH values outside sRGB would make the contrast test disagree with browsers; tokens stay inside sRGB, and the test
  asserts it.
- Fontsource weights add bytes; ship only the weights used (serif 400, grotesk 400/600, mono 400/500).
- Builds on `/mnt/c` are slow; `vite build` of a specimen is small, so acceptable.
