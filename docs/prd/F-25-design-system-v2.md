# F-25: Design system v2 for the story

**Task:** B-30 (fixes from the impeccable critique + audit of F-21) · **Depends on:** F-21 (#22) · **PR:** <#, filled at ship>

## What it is

A second pass on the F-21 design system so it can carry the approved landing story. It adds a chart layer (tokens plus
an SVG `<PriceChart/>` primitive for the price line, the sliding liquidation line, the alarm, the backup path, cuts,
end markers, up to three lanes and a mono clock). It gives the shield gauge a size dimension and the story's full
outcome set, adds form and feedback tokens for the Scene 7 address input, bounds the motion, and adds a small logo with
an SVG favicon and a legible caveat type role. The specimen page shows every new piece.

## Why the system needs it

An independent impeccable review of F-21 (`tasks/design/critique-F21.md`, Critique 22/40, Audit 15/20, 4 P1) found the
system was built for the old gauge-centred hero, not the chart-centred story. Without this, F-22 (scenes 1-6) and F-23
(the address check) would invent strokes, dashes, markers, field and error colours outside the tested token system.
The infinite pulse fails WCAG 2.2.2. The address input would fail 1.4.11, because `--line` is 1.54:1. And the climax,
"still open, 18% of the size", cannot be drawn. Users: F-22/F-23 builders, judges (favicon, legible caveats),
screen-reader and reduced-motion visitors.

## Scope

**In** (the reviewer's top 5, all P1s, and the cheap P2s):

1. **Chart layer.** Tokens: `--stroke-price` (sand, 2px), `--stroke-liq` + `--dash-liq` (sand, `6 4`), `--stroke-act`
   (blue), `--chart-rule`, `--chart-axis`, `--marker-r`, and lane dashes `--dash-lane-none` / `--dash-lane-parked` (Talos
   is solid). Lanes differ by dash and a text label, not by colour alone. Pure geometry in `app/src/chart.ts`, drawn by
   `app/src/PriceChart.tsx`.
2. **Gauge.** The `size` prop scales the boss (centre disc) by area, with a visible minimum, so 18% reads as 18%. Adds
   the states `cut` (scissors, blue), `tooFast` (clock, `--fast`) and `unknown` ("Couldn't check", `?`, `--text-2`),
   each with a glyph and a word. Glyphs move into `gauge.ts`. Readings carry units: "price 16% above liq $181".
3. **Form and feedback.** `--field-bg` (raised), `--field-border` (at least 3:1 on surface and raised), `--placeholder`
   (at least 4.5:1 on the field), and `--error` (a hue clearly apart from `--liq`, always with a `!` glyph and a word).
   `--focus` is sand (`--text`), 3px. Blue means "Talos acted" only. A `.sr-status` `aria-live="polite"` line is used by
   the gauge and the chart, so state changes are announced. The contrast test covers every new pair.
4. **Motion.** The acting pulse runs `--pulse-count: 3` times and then rests as a still ring (WCAG 2.2.2). New tokens:
   `--dur-scene`, `--dur-draw`, `--dur-rewind`, `--ease-in-out`, `--ease-draw`. The reduced-motion contract: each
   animated element renders its end frame (line fully drawn, markers placed, no pulse, no rewind).
5. **Brand at small size.** `ShieldLogo` draws an optical variant at 24px and below (a 40° opening, a larger index mark,
   no inner ring). `app/public/favicon.svg` is built from that variant and linked in `index.html` with a meta
   description, which fixes the console 404. A `.caveat` role uses step-0 mono in `--text`, on the same line as its
   number.
6. **Specimen, screenshots, docs.** The specimen shows the chart with sample Oct 10 Act 1 marks (`$181 → $141`), all
   seven gauge states, the field in its rest, focus, filled and error states, and the logo at 16/24/36px. New
   screenshots at 1440/768/390 and with reduced motion. DESIGN.md is updated to match, including where the shield
   appears in the story: the Scene 7 loading spinner, and the end-of-scene outcome markers.

**Out (and where it goes instead):**

- A bronze colour. The founder declined it: sand is the metal.
- The scroll story, scrubbing, pinning, zoom-to-days and real Oct 10 data wiring: F-22. The address check flow: F-23.
- Gloock preload, the 640-900px breakpoint, `og:image` and the line-height/width tokens (P2/P3): F-22/F-24, when the
  page is served and laid out for real.
- Re-hueing `--fast`. Its new clock glyph and word separate it from `--text-2`, so a hue change waits for a review.

## Design

Files: new `app/src/chart.ts`, `app/src/PriceChart.tsx`, `app/public/favicon.svg`, `tests/unit/app-chart.test.ts`.
Changed: `app/src/{tokens.css,app.css,gauge.ts,ShieldGauge.tsx,ShieldLogo.tsx,App.tsx}`, `app/index.html`,
`tests/unit/{app-contrast,app-gauge}.test.ts`, `docs/design/DESIGN.md`, `docs/design/screenshots/*`.

- `chart.ts` has no DOM and no imports, like `gauge.ts`. Types: `Point = { t: number /* unix s */; price: number }`;
  `Marks = { liq: Point[]` (a step line, so it can slide) `; alarm?: number; backup?: { from: number; to: number };
cuts?: number[]; end?: { t: number; kind: "liquidated" | "open"; note?: string } }`;
  `Lane = { id: "none" | "parked" | "talos"; label: string; points: Point[]; end?: Marks["end"] }` (at most 3).
  Helpers: `scale(domain, range)` (linear, clamped; a zero span maps to the middle), `extent(points, pad)`,
  `linePath(points, x, y)` (`M…L…`), `stepPath(points, x, y, tEnd)` for the liq line, `clock(t)` returning
  `"21:12:41"` in UTC (an optional IANA zone covers the visitor's own time), and `chartLabel(...)` for the aria text.
- `<PriceChart width height points marks lanes? progress?/>`: SVG in a `viewBox`, strokes and dashes from tokens through
  `style`. `progress` (0..1) drives draw-on through `pathLength=1` + `stroke-dashoffset`. Reduced motion forces
  progress 1. `role="img"`, `aria-label={chartLabel}`, and a sibling `.sr-status`.
- Gauge: `bossRadius(size) = max(SHIELD.bossMin, SHIELD.boss * sqrt(clamp01(size)))`, area-true. A null `size` means
  full. `gaugeReading(price, liq)` returns `"price 16% above liq $181"`. `gaugeLabel` gains size and reading.
- Sources: `tasks/design/critique-F21.md` (findings and fixes), `docs/design/landing-story.md` (scenes, Oct 10 marks),
  impeccable 3.0.7 `SKILL.md` + `reference/` (color-and-contrast, motion-design, typography, brand),
  [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 1.4.3, 1.4.11, 2.2.2, 4.1.3.

## Changed in build

- No `--marker-r` token: marker sizes are viewBox units, so they live in `MARK` in `app/src/chart.ts` (`dot` 6, `end`
  11, `endGlyph`, `cut`, `cutLift`), next to the geometry that uses them.
- The small logo needed more than a wider opening to hold at 16-24px: `SHIELD.small = { open: 40 / 360, rimWidth: 22,
mark: "M82 2h36l-18 46z" }`, a thicker rim and a larger mark than step 4 says.
- The pulse is 3 beats of 1600ms (4.8 s), not 1800ms, so it stays inside WCAG 2.2.2's 5 s; each beat ends on the still
  ring.
- A lane's `points` are its own liquidation line and its end marker sits on that line; the aria label and live region
  describe only what `progress` has revealed (`reveal` in `chart.ts`).

## Done when

- [ ] Every new pair meets its threshold: field-border ≥3:1 on surface and raised, placeholder and error ≥4.5:1 on the
      field, focus ≥3:1 on surface, raised and act, caveat ≥4.5:1, chart strokes and markers ≥3:1. `--error` differs
      from `--liq` by at least 40° of hue (`tests/unit/app-contrast.test.ts`).
- [ ] CSS guards: `.caveat` is not `--step--1`, the pulse's iteration count is finite, and `:focus-visible` uses
      `--focus`, not `--act` (`tests/unit/app-contrast.test.ts`).
- [ ] `scale`, `extent`, `linePath` and `stepPath` produce exact paths for fixed inputs: a slide from $181 to $141 at
      21:12:41 gives one vertical step, and a zero-span domain does not divide by zero. `clock` formats UTC and a named
      zone. Lanes are capped at 3 and each has a distinct dash (`tests/unit/app-chart.test.ts`).
- [ ] `bossRadius` is area-proportional with a floor (`size 0.18` gives `sqrt(0.18)` of the boss), all seven states
      have a word and a glyph, and `gaugeReading` names the % above liq and the liq price (`tests/unit/app-gauge.test.ts`).
- [ ] `app/public/favicon.svg` exists and parses as SVG, and `index.html` links it with `rel="icon"`
      (`tests/unit/app-gauge.test.ts`).
- [ ] Screenshots at 1440, 768 and 390 plus reduced motion in `docs/design/screenshots/`: no horizontal scroll at 390,
      no console errors (the favicon 404 is gone), and the reduced-motion shot shows the chart's end frame and a still
      ring. All of this is checked in the Playwright run and noted in the PR.
- [ ] DESIGN.md lists the same tokens as `tokens.css`, the chart contract, all gauge states and the shield's places in
      the story.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint` and `app:build`. `test:program` and `lint:rust` run in `npm run check` but
this PR touches no program code. Feature-specific: the Playwright screenshot run (scrollWidth, console errors, reduced
motion), reviewed by eye.

## Risks and open questions

- `--error` needs a hue that is not red (taken by liquidated) and not bronze (declined). The proposal is a high-L ochre-
  yellow (about hue 95, C 0.11), well apart from sand's chroma. If the founder rejects it, fall back to a sand `!`
  treatment with a `--rule` underline, and keep the glyph and word.
- Scope is wide for one PR, but every item is tokens plus small pure helpers. The guard is to stay lean: no chart
  library, no story logic. F-22 owns behaviour.
- The 24px switch point for the logo is judged by eye from the screenshots. It is a constant, easy to tune.
- `Intl` time-zone formatting under `node --test` depends on full ICU, which Node 24 ships by default.

## Plan

Nothing ports from the prototype (`margin-reserve/app/` is empty); this builds on F-21's `app/`. Steps run in order;
steps marked _(parallel)_ depend only on step 1. Line counts are rough net additions, not quotas; about +600 in all,
tests and docs included.

Two corrections to Design found while planning:

- **Focus on blue.** Sand on `--act` is 2.81:1, so the ring must never sit on blue. It keeps `outline-offset: 3px`,
  which puts it on the surface around the button. The test checks focus on surface and raised (10.4:1) and a CSS guard
  keeps the offset at 2px or more; "focus on act" leaves the Done-when.
- **Draw-on by clip, not dashoffset.** The liq line and the lanes are dashed, and `stroke-dashoffset` draw-on would
  overwrite their dash. One `<clipPath>` rect, `progress` wide, reveals every layer, and a marker shows once its `t` is
  inside the revealed span. One mechanism for all strokes, and the dashes stay intact.

1. **Tokens** (first; everything reads them): `app/src/tokens.css` (+35).
   - Chart, aliases plus sizes: `--stroke-price: var(--text)`, `--stroke-liq: var(--text)`, `--stroke-act: var(--act)`,
     `--chart-rule: var(--rule)`, `--chart-axis: var(--text-2)`, `--stroke-w: 2px`, `--stroke-w-thin: 1.5px`,
     `--marker-r: 5`, `--dash-liq: 6 4`, `--dash-lane-none: 2 4`, `--dash-lane-parked: 8 4`, `--dash-lane-talos: none`.
   - Form: `--field-bg: var(--raised)`, `--field-border: oklch(~56% 0.02 82)` (about #7a7366, 3.2:1 on raised),
     `--placeholder: var(--text-2)` (set apart from typed `--text` by lightness), `--error: oklch(~80% 0.11 95)`
     (ochre), `--focus: var(--text)`, `--focus-w: 3px`.
   - Motion: `--pulse-count: 3`, `--dur-scene: 900ms`, `--dur-draw: 1400ms`, `--dur-rewind: 700ms`,
     `--ease-in-out: cubic-bezier(0.65, 0, 0.35, 1)`, `--ease-draw: cubic-bezier(0.33, 1, 0.68, 1)`.
2. **Contrast test** _(parallel)_: `tests/unit/app-contrast.test.ts` (+45).
   - Resolve `--a: var(--b)` aliases into `tokens`; widen the non-colour filter (`stroke-w|marker|dash|pulse|focus-w`).
   - New PAIRS: field-border on surface and raised (3); placeholder and error on field-bg (4.5); error on surface
     (4.5); focus on surface and raised (3); chart strokes price, liq, act and axis on surface and raised (3); the
     open, liq and act markers on surface and raised (3); caveat text (`--text`) on surface (4.5).
   - `--error` and `--liq` differ by at least 40 degrees of hue.
   - CSS guards on `app.css` (listed under test case 2).
   - The specimen hex test still requires every real OKLCH colour in PALETTE, so the specimen gains rows for
     `--field-border` and `--error`.
3. **Chart geometry** _(parallel)_: new `app/src/chart.ts` (~75), no DOM, no imports.
   - Types `Point`, `Marks`, `Lane` as in Design.
   - `scale([d0, d1], [r0, r1])`: linear, clamped; a zero span maps to the middle.
   - `extent(points, pad)`: `{ t: [min, max], price: [min - pad, max + pad] }`.
   - `linePath`: `M x y L ...`, rounded to 0.1.
   - `stepPath(liq, x, y, tEnd)`: holds each level until the next `t`, one vertical step, ends at `tEnd`.
   - `clock(t, timeZone = "UTC")`: `Intl.DateTimeFormat("en-GB", { hourCycle: "h23" })`, gives `"21:12:41"`.
   - `MAX_LANES = 3`; `chartLanes(lanes)` keeps the first 3, throws on a duplicate id, dash `var(--dash-lane-<id>)`.
   - `chartLabel(points, marks, lanes)`: e.g. "Price $196.55 to $208.69, 21:00 to 21:20 UTC; liquidation line $181 to
     $141; alarm 21:12:29; still open".
4. **Gauge helpers** _(parallel)_: `app/src/gauge.ts` (+40).
   - `GaugeState` gains `cut`, `tooFast`, `unknown`; words "Cut 25%", "Too fast", "Couldn't check".
   - `GLYPH` path strings move here from `ShieldGauge.tsx` and gain scissors (cut), a clock face (tooFast) and `?`
     (unknown), so the chart and the gauge share them.
   - `SHIELD.bossMin: 6`; `bossRadius(size = 1) = max(bossMin, boss * sqrt(clamp01(size)))`.
   - `gaugeReading(price, liq)`: `price ${round((price / liq - 1) * 100)}% above liq $${round(liq)}`, clamped at 0, so
     210 over 181 gives "price 16% above liq $181".
   - `gaugeLabel(value, reserve, state, size?)` adds "size 18%" when size is below 1.
   - Small-logo geometry: `SHIELD.small = { open: 40 / 360, mark: "M86 4h28l-14 40z" }` and `SMALL_LOGO_PX = 24`.
5. **Chart primitive** (after 1 and 3): new `app/src/PriceChart.tsx` (~85).
   - Props `{ width, height, points, marks, lanes?, progress = 1 }`, drawn in a `viewBox` with a padded plot box.
   - Layers in order: rules and axis; the liq `stepPath` (dashed); lanes (own dash plus a text label at the end); the
     price line; the backup path (blue segment `backup.from` to `backup.to`); cut ticks (blue); the alarm dot (blue);
     the end marker (open: green circle with the check glyph; liquidated: red circle with the cross); a mono clock
     top-right at the revealed time.
   - `progress` sets the clip rect; a reduced-motion `matchMedia` read forces 1.
   - `role="img"`, `aria-label={chartLabel(...)}`, and a sibling `<p className="sr-status" aria-live="polite">` that
     announces the end marker once revealed.
6. **Gauge and logo** (after 4): `app/src/ShieldGauge.tsx` (+15), `app/src/ShieldLogo.tsx` (+12).
   - Gauge: optional `size`, `price`, `liq`. The boss uses `bossRadius(size)`; the reading shows `gaugeReading` when a
     price is given, else the current "% from liquidation"; a `.sr-status` live line carries the state word.
   - Logo: at `size <= SMALL_LOGO_PX`, the rim uses `SHIELD.small.open`, the larger mark, no inner ring; boss kept.
7. **Favicon and head** _(parallel)_: new `app/public/favicon.svg` (~8), the small variant written with fixed numbers,
   sand on charcoal; `app/index.html` (+2): `<link rel="icon" type="image/svg+xml" href="/favicon.svg">` and
   `<meta name="description">`.
8. **Styles** (after 1, 5, 6): `app/src/app.css` (+75).
   - `.chart` classes read the stroke, dash and marker tokens.
   - Gauge `data-state`: cut `--act`, tooFast `--fast`, unknown `--text-2`.
   - Pulse: `var(--dur-pulse) var(--ease-out) var(--pulse-count) forwards`, ending as a still ring at opacity 1
     (keyframes `0%`, `80%` fade out, `100%` still ring).
   - `:focus-visible { outline: var(--focus-w) solid var(--focus); outline-offset: 3px }`.
   - `.field`: rest, `:focus-visible`, filled, and `[aria-invalid="true"]` (an `--error` border plus a `!` glyph and a
     word); `::placeholder` in `--placeholder`.
   - `.sr-status` visually hidden; `.caveat` mono `--step-0` in `--text`.
   - Reduced motion: still ring, the chart with no transition and at progress 1, the gauge distance, the CTA.
9. **Specimen** (after 5 to 8): `app/src/App.tsx` (+65).
   - PALETTE rows for `--field-border` and `--error`.
   - A "Chart" section: a hand-written Oct 10 Act 1 sample (about 12 points, 21:00 to 21:20 UTC = 1760130000 to
     1760131200; liq 181 to 141 at 1760130761; alarm 1760130749; backup 1760130749 to 1760130761; end open), and a
     second chart with three lanes (none ends liquidated at 1760130861, parked liquidated, talos open). Each carries a
     `.caveat` "simulation".
   - All 7 gauge states, one with `size={0.18}` and a price reading.
   - A "Field" section: rest, focus (shown by a class), filled and error, each with a label, plus a live error line.
   - The logo at 16, 24 and 36px. The footer's "bronze guardian" stays: it is the myth, not a colour.
10. **Helper tests** (after 3, 4, 7): new `tests/unit/app-chart.test.ts` (~70), `tests/unit/app-gauge.test.ts` (+35).
11. **Checks**: in WSL, `npm run lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`. No program build; no Rust is
    touched.
12. **Screenshots** (after 9 and 11): `npm run app:dev`, then Playwright full-page shots at 1440, 768 and 390, plus
    1440 with `prefers-reduced-motion: reduce`, to `docs/design/screenshots/specimen-{1440,768,390,1440-reduced}.png`.
    At each width assert `scrollWidth <= innerWidth` and 0 console errors (no favicon 404). Look at every shot: the
    logo at 16px, the chart at 390, the still ring.
13. **Docs** (last): `docs/design/DESIGN.md` (+50 net).
    - Frontmatter colours gain field-border and error.
    - New sections: "Chart layer" (tokens, the `<PriceChart/>` contract, lanes by dash plus label); gauge states (a
      table of 7: colour, glyph, word; plus size); "Form and feedback"; motion tokens and the reduced-motion end-frame
      contract; the small logo, favicon and `.caveat`.
    - "Where the shield appears in the story": the Scene 7 spinner (the rim draws on; a still ring with reduced
      motion), the end-of-scene outcome markers, the masthead.
    - The Overview title drops "Bronze": there is no bronze token.

**Independent:** 2, 3, 4 and 7 run side by side after 1. 5 needs 3; 6 needs 4; 8 needs 5 and 6; 9 to 13 are
sequential.

**Test cases (one per Done-when item, plus the guards):**

1. Contrast: every new PAIRS row passes its minimum, aliases included; `hue(--error) - hue(--liq) >= 40`; an alias whose
   target is missing fails the declares-every-role test.
2. CSS guards: `.caveat` is not `--step--1`; `.gauge .pulse` has no `infinite` and uses `var(--pulse-count)`;
   `:focus-visible` uses `var(--focus)`, not `--act`, with `outline-offset` of at least 2px; the reduced-motion block
   names `.pulse` and `.chart`.
3. Chart (`app-chart.test.ts`): `scale([0, 10], [0, 100])(5) === 50`, clamped at both ends, and
   `scale([3, 3], [0, 100])(3) === 50` with no `NaN`; `extent` adds the pad; `linePath` of three fixed points equals an
   exact string; `stepPath` of 181 at 1760130000 then 141 at 1760130761 has exactly one vertical segment (equal x,
   different y) at the x of 21:12:41 and ends at `tEnd`; `clock(1760130761) === "21:12:41"` and
   `clock(1760130761, "Asia/Singapore") === "05:12:41"`; `chartLanes` drops a 4th lane and throws on a duplicate id;
   the `--dash-lane-*` values in `tokens.css` are pairwise distinct; `chartLabel` names the liq slide and the outcome.
4. Gauge (`app-gauge.test.ts`): `bossRadius(1) === SHIELD.boss`, `bossRadius(0.18)` is `SHIELD.boss * Math.sqrt(0.18)`
   (area ratio 0.18), `bossRadius(0) === SHIELD.bossMin`; all 7 states have a non-empty word and glyph;
   `gaugeReading(210, 181) === "price 16% above liq $181"` and below liq it clamps to 0%; `gaugeLabel` with size 0.18
   says "size 18%".
5. Favicon (`app-gauge.test.ts`): `app/public/favicon.svg` starts with `<svg` and has `xmlns` and `viewBox`;
   `app/index.html` matches `rel="icon"[^>]*href="/favicon.svg"` and has `meta name="description"`.
6. Screenshots: the Playwright run (step 12) shows scrollWidth within the viewport at 390, 0 console errors, and the
   reduced-motion shot shows the chart's end marker and the still ring; the outcome goes in the PR body.
7. DESIGN.md: one test in `app-contrast.test.ts` reads both files and checks every `--name` in `tokens.css` appears in
   DESIGN.md, so this item is automated.
