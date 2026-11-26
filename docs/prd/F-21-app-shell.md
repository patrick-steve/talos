# F-21: Frontend shell

**Task:** B-30 (frontend foundation) · **Depends on:** F-00..F-19 (main) · **PR:** [#22](https://github.com/patrick-steve/talos/pull/22)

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
- Fontsource weights add bytes; ship only the weights used (serif 400, grotesk 400/700, mono 400).
- Builds on `/mnt/c` are slow; `vite build` of a specimen is small, so acceptable.

## Plan

Steps run in order. Steps marked _(parallel)_ depend only on step 1 and can be done side by side. Line counts are
rough targets, not quotas.

1. **Scaffold `app/`** (everything else needs it). In WSL with Node 24, write `package.json` by hand, then
   `npm i react@19 react-dom@19 @fontsource/gloock @fontsource/schibsted-grotesk @fontsource/jetbrains-mono` and
   `npm i -D vite @vitejs/plugin-react typescript @types/react @types/react-dom eslint eslint-plugin-react-hooks globals`
   (current majors; the lockfile pins them).
   - `app/package.json` (~25): `"type": "module"`, engines node >=24, scripts `dev`, `build`
     (`tsc --noEmit && vite build`), `preview`, `lint` (`eslint .`), `typecheck`.
   - `app/tsconfig.json` (~20): strict, `moduleResolution: bundler`, `jsx: react-jsx`, `lib: [ES2022, DOM]`, `noEmit`,
     include `src` and `vite.config.ts`.
   - `app/vite.config.ts` (~6): the `react()` plugin only.
   - `app/index.html` (~15): `lang="en"`, title "Talos", `color-scheme: dark`, mounts `#root`.
   - `app/src/main.tsx` (~12): imports the latin-subset font files actually used (serif 400, grotesk 400/700, mono
     400), `tokens.css` and `app.css`, and renders `<App/>` in `StrictMode`.
2. **Tokens** _(parallel)_: `app/src/tokens.css` (~60). One `:root` block. Colour roles `--surface`, `--raised`,
   `--line`, `--text`, `--text-2`, `--rule`, `--act`, `--act-ink` (text on blue buttons), `--open`, `--liq`, `--fast`,
   each `oklch(L C H)` with a trailing hex comment. Font stacks `--font-display`, `--font-body`, `--font-mono`. Type
   scale `--step--1..--step-5` at ratio 1.25, with fluid `clamp()` on the top two steps. Spacing `--space-1..--space-8`
   on a 4px base. `--radius`, `--dur-fast`, `--dur-slow`, `--ease-out`. All values inside the sRGB gamut.
3. **Gauge math** _(parallel)_: `app/src/gauge.ts` (~35). `type GaugeState`, `clamp01`, `arc(fraction, radius)`
   returning `{ dash, gap }` for `stroke-dasharray`, a `STATE_WORD` map, and `gaugeLabel(value, reserve, state)`. No DOM
   and no imports, so the root `tsc` and `node --test` load it as is.
4. **Shield logo** _(parallel)_: `app/src/ShieldLogo.tsx` (~25). A round shield in a `0 0 200 200` viewBox: rim circle,
   inner ring, central boss, and one sharp detail on the rim so it reads as a shield, not a target. `currentColor`,
   `role="img"`, `<title>Talos</title>`, a `size` prop.
5. **Shield gauge** (after 3 and 4): `app/src/ShieldGauge.tsx` (~60). Same geometry as the logo. The outer sand ring
   is `reserve` and the inner ring is `value` (distance to liquidation), both via `arc()`. Colour by state: watching
   `--text-2`, acting `--act` plus a pulse ring, saved `--open`, liquidated `--liq`. The state word and a small glyph sit
   as text under the circle so colour is never the only signal. `role="img"` with `aria-label={gaugeLabel(...)}`, and
   the inner SVG is `aria-hidden`.
6. **Specimen** (after 2 and 5): `app/src/App.tsx` (~70) and `app/src/app.css` (~90). Sections: the logo with a
   one-line purpose; palette swatches (token name, hex, role sentence, sample text on it); the type scale (one line per
   step in the family it is used for, numbers in mono with `tabular-nums`); the four gauge states side by side,
   wrapping to a 2x2 grid at 390px; a blue CTA button showing `--act` and `--act-ink`. Body text `max-width: 68ch`. The
   pulse keyframes animate `opacity` and `transform` only, ease-out, and `@media (prefers-reduced-motion: reduce)` swaps
   the pulse for a static ring. Stay out of the editorial-typographic lane that `brand.md` lists (no italic display, no
   lowercase tracked mono labels, no three rule-separated columns): the shield carries the page, not rules and labels.
7. **Lint wiring** (after 1): `app/eslint.config.js` (~15) spreads `../eslint.config.js`, adds the
   `eslint-plugin-react-hooks` recommended flat config and `globals.browser`, and ignores `dist/`. The root
   `eslint.config.js` adds `app/` to `ignores`, because the app is linted by its own config, which has the React
   plugin. The root `.prettierignore` adds `app/dist/` (`package-lock.json` and `node_modules/` already match at any
   depth).
8. **Root scripts and CI** (after 7): root `package.json` adds `app:dev` (`npm --prefix app run dev`), `app:build` and
   `app:lint` (`npm --prefix app run lint`), and appends `&& npm run app:lint && npm run app:build` to `check`.
   `.github/workflows/ci.yml` adds an `app` job: checkout, setup-node 24 with the npm cache over both lockfiles
   (`cache-dependency-path`), `npm ci`, `npm ci --prefix app`, then lint, typecheck and build with
   `npm --prefix app run ...`. `CONTRIBUTING.md` gets an `app/` row in Layout, `app:lint` and `app:build` rows in
   Checks, and a note that `npm ci --prefix app` is needed once.
9. **Tests** (after 2 and 3, parallel with 4 to 8):
   - `tests/unit/app-contrast.test.ts` (~80): parses `--name: oklch(...)` from `tokens.css`, then converts OKLCH to
     OKLab to linear sRGB (Ottosson's matrices) and computes WCAG luminance and ratio.
   - `tests/unit/app-gauge.test.ts` (~40): imports `../../app/src/gauge.js`.
10. **Docs** _(parallel)_: copy `PRODUCT.md`, `landing-brief.md` and `landing-story.md` into `docs/design/` and run
    Prettier on them. Write `docs/design/DESIGN.md` (~120) in the Stitch shape: YAML frontmatter with hex colours and
    the OKLCH values in prose (option (b) in `document.md`), then Overview, Colors, Typography, Elevation, Components,
    Do's and Don'ts, from the final `tokens.css` and font picks. `docs/README.md` gets a "Design" list that links the
    four files. This PRD's Done-when boxes are ticked at ship.
11. **Verify** (last): in WSL run `npm run app:build && npm --prefix app run preview -- --port 4173`. Take full-page
    Playwright screenshots at 1440x900 and 390x844 into `docs/design/screenshots/specimen-1440.png` and
    `specimen-390.png` (each under about 400 KB; if larger, describe them instead of committing), and check
    `scrollWidth <= innerWidth` at 390. Look at both against the impeccable slop test and absolute bans, fix, reshoot,
    and note the findings for the PR body. Then run `npm run check` in WSL and add any pitch-worthy fact to
    `tasks/marketing/07-from-the-build.md`.

### Files

| File                                           | Purpose                                                  |
| ---------------------------------------------- | -------------------------------------------------------- |
| `app/package.json`, `app/package-lock.json`    | App deps and scripts, pinned                             |
| `app/tsconfig.json`                            | Strict TS for the browser build                          |
| `app/vite.config.ts`                           | Vite with the React plugin                               |
| `app/index.html`                               | Entry page, dark colour scheme                           |
| `app/eslint.config.js`                         | Root rules plus react-hooks and browser globals          |
| `app/src/main.tsx`                             | Fonts, CSS and the React mount                           |
| `app/src/tokens.css`                           | The only source of colour, type, space and motion values |
| `app/src/app.css`                              | Specimen layout, gauge pulse, reduced-motion rule        |
| `app/src/gauge.ts`                             | Pure gauge math and the aria label                       |
| `app/src/ShieldLogo.tsx`                       | The round shield mark                                    |
| `app/src/ShieldGauge.tsx`                      | The shield as an instrument                              |
| `app/src/App.tsx`                              | The design specimen page                                 |
| `tests/unit/app-contrast.test.ts`              | AA contrast, no pure black or white, hex anchors         |
| `tests/unit/app-gauge.test.ts`                 | Clamping, arc mapping, aria labels                       |
| `docs/design/*.md`, `docs/design/screenshots/` | Approved design copies, DESIGN.md, specimen screenshots  |
| `package.json`, `eslint.config.js`             | `app:*` scripts, `check`, root lint ignores `app/`       |
| `.prettierignore`, `.github/workflows/ci.yml`  | Ignore `app/dist/`; the CI `app` job                     |
| `CONTRIBUTING.md`, `docs/README.md`            | Layout and Checks rows for the app; design doc links     |

### Test cases

One per Done-when item, plus guards:

1. _AA pairs_ (`app-contrast`): a table of `[fg, bg, min]` for every pair the app uses. `text` and `text-2` on
   `surface` and `raised` at 4.5. `act`, `open`, `liq` and `fast` on `surface` and `raised` at 3 (UI marks and large
   state words); any status colour used for body-size text is listed at 4.5 instead. `act-ink` on `act` at 3: the CTA label is 21px
   bold (WCAG large text) and no ink short of black reaches 4.5 on `#2f6bff`; a guard asserts `.cta` keeps that font. `line`
   and `rule` on `surface` at 3 only where they mark a meaningful UI boundary; otherwise they are listed as decorative
   with a comment. Each row asserts `ratio >= min` and puts the ratio in the message.
2. _No pure black or white_ (`app-contrast`): no parsed token converts to `#000000` or `#ffffff`.
3. _Hex anchors_ (`app-contrast`): `surface`, `text` and `act` convert to `#1e1e1c`, `#d8cbb3` and `#2f6bff` within
   1/255 per channel.
4. _Gamut guard_ (`app-contrast`): every token's linear sRGB is within [0, 1] before clamping, so the test agrees with
   browsers.
5. _Parser guard_ (`app-contrast`): the parser finds every role the pair table names, so a renamed token fails loudly
   instead of silently skipping a pair.
6. _Converter guard_ (`app-contrast`): known values (the black on white ratio is 21, and white's OKLCH round-trips), so
   a broken matrix cannot pass case 1 by accident.
7. _Clamp_ (`app-gauge`): `clamp01(-1)` is 0, `clamp01(2)` is 1, `NaN` gives 0.
8. _Arc mapping_ (`app-gauge`): `arc(0, r).dash` is 0, `arc(1, r).dash` is `2πr`, `arc(0.5, r)` is half, and
   out-of-range input is clamped.
9. _Aria labels_ (`app-gauge`): for each of the four states the label names the rounded distance %, the reserve % and
   the state word; out-of-range inputs show 0% and 100%.
10. _app:lint and app:build_: run in WSL and in the CI `app` job (the job is the test).
11. _`npm run check`_: a full run in WSL, with counts in the PR body.
12. _Screenshots_: both files present, `scrollWidth <= innerWidth` at 390 checked in the Playwright script, and a
    slop-test note in the PR.
13. _DESIGN.md matches tokens.css_: checked by hand at ship. The builder prints each token's sRGB hex once from the
    contrast converter and pastes it into the frontmatter. Not a test, to keep the docs test about links.
14. _Existing guard_: `tests/unit/docs.test.ts` still passes with the new `docs/README.md` links, since it checks
    that they resolve.

### Independence

After step 1, steps 2, 3, 4 and the doc copies in step 10 are independent. Step 5 needs 3 and 4. Step 6 needs 2 and 5.
Steps 7 and 8 need only 1. Step 9 needs 2 and 3. DESIGN.md (in step 10) and step 11 come last because they record what
was built. New code totals about 450 lines of app and test code, plus about 120 lines of DESIGN.md.
