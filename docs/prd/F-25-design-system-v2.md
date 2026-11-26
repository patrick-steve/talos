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
