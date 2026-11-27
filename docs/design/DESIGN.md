---
name: Talos
description: A guardian that speaks like an instrument. A price chart tells the story; one round shield is the logo and the gauge.
colors:
  surface: "#1e1e1c"
  raised: "#262624"
  line: "#3f3d38"
  text: "#d8cbb3"
  text-2: "#aea390"
  rule: "#635d51"
  act: "#2f6bff"
  act-ink: "#0b0f18"
  open: "#76be86"
  liq: "#c87866"
  fast: "#978e7e"
  field-border: "#7a7467"
  error: "#d4bd67"
typography:
  display:
    fontFamily: "Gloock, Georgia, serif"
    fontSize: "clamp(3.242rem, 1.6rem + 4.4vw, 5.5rem)"
    fontWeight: 400
    lineHeight: 0.98
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Gloock, Georgia, serif"
    fontSize: "clamp(2.594rem, 1.9rem + 1.8vw, 3.5rem)"
    fontWeight: 400
    lineHeight: 1.05
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Gloock, Georgia, serif"
    fontSize: "2.075rem"
    fontWeight: 400
    lineHeight: 1.1
  lead:
    fontFamily: "Schibsted Grotesk, Segoe UI, system-ui, sans-serif"
    fontSize: "1.328rem"
    fontWeight: 400
    lineHeight: 1.45
  body:
    fontFamily: "Schibsted Grotesk, Segoe UI, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "0.01em"
  label:
    fontFamily: "Schibsted Grotesk, Segoe UI, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
  numeric:
    fontFamily: "JetBrains Mono, ui-monospace, Consolas, monospace"
    fontSize: "0.85rem"
    fontWeight: 400
    fontFeature: "tnum"
  caveat:
    fontFamily: "JetBrains Mono, ui-monospace, Consolas, monospace"
    fontSize: "1.0625rem"
    fontWeight: 400
rounded:
  sm: "6px"
  full: "50%"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "24px"
  "6": "32px"
  "7": "48px"
  "8": "64px"
components:
  button-primary:
    backgroundColor: "{colors.act}"
    textColor: "{colors.act-ink}"
    typography: "{typography.lead}"
    rounded: "{rounded.sm}"
    padding: "16px 24px"
  swatch:
    rounded: "{rounded.full}"
    size: "44px"
  gauge-state-word:
    textColor: "{colors.text}"
    typography: "{typography.label}"
  gauge-reading:
    textColor: "{colors.text-2}"
    typography: "{typography.numeric}"
  field:
    backgroundColor: "{colors.raised}"
    borderColor: "{colors.field-border}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "12px 16px"
---

# Design System: Talos

What is implemented in `app/` as of F-25. The single source of every value is
[app/src/tokens.css](../../app/src/tokens.css); this file describes it. Hex in the frontmatter is for tools; the OKLCH
values below are canonical. Product context: [PRODUCT.md](PRODUCT.md). Story and copy rules:
[landing-story.md](landing-story.md), [landing-brief.md](landing-brief.md).

## 1. Overview: The Sand Instrument

Watchful, precise, honest. A dark, warm, low-glare page (a judge reading fast in the evening, one tab among fifty)
where charcoal and sand carry everything and one electric blue appears only where Talos does something. Sand is the
metal: there is no bronze token. The story is told on a price chart (section 5). The brand is a round Greek shield
whose rim opens at 12 o'clock for a sharp index mark. As the logo it is drawn in sand; as the gauge the rim is the
reserve, the inner ring the distance to liquidation, the index mark the liquidation line and the boss the position's
size.

- Colour strategy: Restrained. Tinted neutrals plus one accent under about 10% of a page.
- Layout: left-aligned, asymmetric two-column hero; generous section rhythm (`clamp(48px, 9vw, 112px)`) and tight
  groupings inside; body measure 68ch; page gutter `clamp(16px, 5vw, 64px)`, max width 76rem.
- Motion: one meaning, one move, and bounded (section 7).
- Anti-references: crypto neon on black, gradient blobs, marble and columns, hero-metric templates, card grids,
  fear-selling red.

## 2. Colors: The Charcoal and Sand Palette

| Token            | OKLCH                         | Hex       | Means                                                    |
| ---------------- | ----------------------------- | --------- | -------------------------------------------------------- |
| `--surface`      | `oklch(23.43% 0.0038 106.7)`  | `#1e1e1c` | The ground                                               |
| `--raised`       | `oklch(26.8% 0.0045 100)`     | `#262624` | A band that sits forward (depth by lightness, no shadow) |
| `--line`         | `oklch(36% 0.008 90)`         | `#3f3d38` | Ring tracks, swatch borders (decorative)                 |
| `--text`         | `oklch(84.64% 0.0355 82.9)`   | `#d8cbb3` | Words, the price line, the reserve, the index mark       |
| `--text-2`       | `oklch(72% 0.03 82)`          | `#aea390` | Secondary words, readings                                |
| `--rule`         | `oklch(48% 0.02 82)`          | `#635d51` | Faint marks, never text (decorative)                     |
| `--field-border` | `oklch(56% 0.02 82)`          | `#7a7467` | An input's edge, 3:1 on both grounds                     |
| `--act`          | `oklch(58.06% 0.2289 263.86)` | `#2f6bff` | Talos acted: CTAs, alarm, backup path, cuts, pulse       |
| `--act-ink`      | `oklch(17% 0.02 264)`         | `#0b0f18` | Label on blue, large bold text only                      |
| `--open`         | `oklch(74% 0.11 150)`         | `#76be86` | Still open, saved                                        |
| `--liq`          | `oklch(65.5% 0.105 33)`       | `#c87866` | Liquidated                                               |
| `--fast`         | `oklch(65% 0.025 82)`         | `#978e7e` | Too fast, the honest limit                               |
| `--error`        | `oklch(80% 0.11 95)`          | `#d4bd67` | Your input needs fixing (ochre, never liquidated)        |

Every other colour token is an alias (`var(--name)`) of these, named for its job: the chart's `--stroke-price`,
`--stroke-liq`, `--stroke-act`, `--chart-rule`, `--chart-axis` (section 5) and the form's `--field-bg`,
`--placeholder`, `--focus` (section 6).

Neutrals lean toward the sand hue (82-107), so charcoal and sand read as one material. All values are inside sRGB.
`tests/unit/app-contrast.test.ts` resolves the aliases, converts each token and asserts WCAG AA on both grounds: text,
text-2, open, liq, fast and error at 4.5:1 or better (lowest: liq on raised, 4.57); act, the chart strokes, the field
border and the focus ring at 3:1 as UI marks (act 3.71 on surface, 3.37 on raised); placeholder and error at 4.5:1 on
the field. It also checks that `--error` is at least 40 degrees of hue from `--liq` (it is 62), the CSS guards in
section 7, and that this file names every token. Blue is never body text. No ink reaches 4.5:1 on `#2f6bff` short of
black, so the button label is 21px bold (WCAG large text) in `--act-ink` at 4.25:1. The pair list is kept by hand:
every new colour pairing must be added to `PAIRS` in the test.

## 3. Typography: Serif Headlines, Grotesk Words, Mono Numbers

- **Gloock** (`--font-display`; display, title; 400 only): a sharp, high-contrast serif with heavy wedge serifs. It
  reads like a carved instrument maker's plate, not a magazine. Never italic.
- **Schibsted Grotesk** (`--font-body`; body, lead, labels; 400 and 700): a newspaper grotesk with a firm, plain voice
  for honest copy.
- **JetBrains Mono** (`--font-mono`; 400, `tabular-nums`): every number, time, hex and address.

Picked against impeccable's reflex-reject list (no Fraunces, Inter, Plex, Space, DM or Instrument families).
Self-hosted from `@fontsource` (latin subset, woff2, `font-display: swap`); only these four files are imported.

Scale: major third (1.25) from a 17px body: `--step--1` 0.85rem, `--step-0` 1.0625rem, `--step-1` 1.328rem,
`--step-2` 1.66rem, `--step-3` 2.075rem, then two fluid display steps: `--step-4` `clamp(2.594rem, 1.9rem + 1.8vw,
3.5rem)` and `--step-5` `clamp(3.242rem, 1.6rem + 4.4vw, 5.5rem)`. Adjacent steps stay at least 1.25 apart at every
width. Light-on-dark compensation: body line-height 1.6 and 0.01em tracking. Headings use `text-wrap: balance`, body
`text-wrap: pretty`.

**Caveat** (`.caveat`): "simulation", "n = 1" and "our arithmetic" sit on the same line as the number they qualify, in
mono at `--step-0` in `--text`. Never `--step--1`, never dimmed: an honest limit is not fine print (a CSS guard checks).

Space is a 4px scale: `--space-1` 4px, `--space-2` 8px, `--space-3` 12px, `--space-4` 16px, `--space-5` 24px,
`--space-6` 32px, `--space-7` 48px, `--space-8` 64px. `--radius` is 6px and `--measure` 68ch.

## 4. Elevation and components

Flat. Depth comes from lightness only: `--surface` for the page, `--raised` for a full-bleed band (painted with a
`box-shadow` spread and clipped, so it never widens the page). No drop shadows, no blur, no glass.

- **Button (primary)**: `--act` fill, `--act-ink` label at 21px bold, radius 6px, padding 16px 24px. Hover lifts 2px
  (150ms quart-out). Focus is the shared sand ring (section 6), offset clear of the blue.
- **ShieldLogo** (`app/src/ShieldLogo.tsx`): 200x200 viewBox, `currentColor`. Rim r=82 stroke 16 with a 20deg opening
  at the top, inner ring r=52 stroke 7, boss r=20, and a triangular index mark in the opening. At 24px and below
  (`SMALL_LOGO_PX`) it draws the optical small cut, `SHIELD.small`: a 40deg opening, a stroke-22 rim, no inner ring and
  a mark 36 wide, so it reads as a shield and not a bullseye. `app/public/favicon.svg` is that cut in sand on a
  charcoal tile, linked from `index.html` next to a meta description. `role="img"`, `aria-label="Talos"`; `decorative`
  makes it `aria-hidden` where a visible "Talos" sits beside it.
- **ShieldGauge** (`app/src/ShieldGauge.tsx`, `<ShieldGauge value reserve state size? price? liq?/>`): the same
  drawing. Rim arc = `reserve` in `--text` over a `--line` track; inner arc = `value` (distance to liquidation) in the
  state colour; the index mark stays sand. The boss takes the state colour and its radius is `bossRadius(size)` =
  `max(6, 20 * sqrt(size))`: area-true, so "still open, 18% of the size" is a disc of 18% the area. Under the circle:
  glyph and word in 700 grotesk, then the reading in mono with units ("price 16% above liq $181" when `price` and
  `liq` are given, else "16% from liquidation"), the reserve and, below full size, the size. The svg is `role="img"`
  with a label such as "Talos gauge: 16% from liquidation, reserve 0%, size 18%, Still open"; a `.sr-status` line
  announces the state word on change.
- **Swatch**: a 44px disc (the shield's circle again) with a 1px `--line` border, token name in mono, meaning in
  `--text-2`, hex in mono.

| State        | Colour     | Glyph         | Word           |
| ------------ | ---------- | ------------- | -------------- |
| `watching`   | `--text-2` | open circle   | Watching       |
| `acting`     | `--act`    | up arrow      | Talos acting   |
| `cut`        | `--act`    | scissors      | Cut 25%        |
| `saved`      | `--open`   | check         | Still open     |
| `tooFast`    | `--fast`   | clock         | Too fast       |
| `unknown`    | `--text-2` | question mark | Couldn't check |
| `liquidated` | `--liq`    | cross         | Liquidated     |

The glyphs live in `GLYPH` (`app/src/gauge.ts`), shared by the gauge and the chart's markers.

## 5. The chart layer

The story (scenes 1-6 of [landing-story.md](landing-story.md)) is a pinned price chart. `app/src/chart.ts` holds the
pure geometry (`scale`, `extent`, `linePath`, `stepPath`, `priceAt`, `between`, `clock`, `chartLanes`, `chartLabel`);
`app/src/PriceChart.tsx` draws it. F-22 owns scrolling, zoom and real data; this is the primitive.

```ts
<PriceChart width height points marks lanes? progress? />
// points: { t: unix seconds, price }[]
// marks:  { liq: Point[] (a step line, so $181 -> $141 slides), alarm?: t, backup?: { from, to }, cuts?: t[],
//           end?: { t, kind: "liquidated" | "open", note? } }
// lanes:  up to 3 of { id: "none" | "parked" | "talos", label, points, end? }; points is the lane's own
//         liquidation line, and its end marker sits on that line at end.t (the chart's own end sits on the price)
// progress: 0..1, how far the chart is drawn; only marks with t <= the drawn time show, and the aria label and the
//         live region describe that revealed state, never an outcome still ahead
```

| Layer            | Drawn as                                                 | Tokens                                                        |
| ---------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| Rules, axis      | three faint horizontal rules and a baseline              | `--chart-rule`, `--chart-axis`                                |
| Liquidation line | sand step line, dashed                                   | `--stroke-liq`, `--stroke-w-thin`, `--dash-liq`               |
| Price line       | sand, 2px                                                | `--stroke-price`, `--stroke-w`                                |
| Backup path      | blue segment over the price line, 4px                    | `--stroke-act`                                                |
| Cuts             | blue scissors (`MARK.cut`) lifted above the line         | `--stroke-act`                                                |
| Alarm            | blue dot, r 6 (`MARK.dot`)                               | `--stroke-act`                                                |
| End: still open  | green disc r 11 (`MARK.end`) with a check, and the words | `--open`                                                      |
| End: liquidated  | red disc with a cross, and the words with the time       | `--liq`                                                       |
| Lanes            | each its own dash and a text label, never colour alone   | `--dash-lane-none`, `--dash-lane-parked`, `--dash-lane-talos` |
| Clock            | mono, top right, the revealed time in UTC                | `--font-mono`                                                 |

Strokes use `vector-effect: non-scaling-stroke`, so widths stay in pixels as the viewBox scales, and every label (liq
prices, clock, lane legend) is HTML, so it stays legible at 390px. `progress` (0..1) reveals the chart through one
`<clipPath>` rect rather than `stroke-dashoffset`, so dashed lines keep their dash; a marker appears once its time is
revealed. The svg is `role="img"` with `chartLabel` ("Price $196.55 to $194.20, 21:00 to 21:20 UTC; liquidation line
$181 to $141; alarm 21:12:29; still open, full size" at the end frame), built by `reveal` from what is drawn so far;
a `.sr-status` line announces the latest revealed outcome (by time, not by array order).

**Where the shield appears in the story.** Not in scenes 1-6: those belong to the chart. The shield is the masthead
logo and the favicon; its glyphs are the chart's end-of-scene markers (check, cross, scissors); in Scene 7 it is the
loading state while an address is checked (the rim draws on over `--dur-draw`; with reduced motion, a still ring and
the word "Checking"). The full gauge is kept for the address results and the sandbox (Scene 11).

## 6. Form and feedback

For the Scene 7 address input (`.field`): `--field-bg` (raised), a 1px `--field-border` edge (3:1 on both grounds,
WCAG 1.4.11, where `--line` was 1.54:1), mono text in `--text`, `--placeholder` (`--text-2`, 6.1:1 on the field).
Filled, the edge lifts to `--text-2`. Invalid (`aria-invalid="true"`), the edge is 2px `--error` and the message below
reads "! Not a full address..." in `--error`: a glyph and a word, never colour alone. The message `<p>` is always
rendered, with `aria-live="polite"` and reserved height, so an error is announced and never shifts the page.

Focus everywhere is `outline: var(--focus-w) solid var(--focus)`: `--focus-w` 3px of `--focus` sand, 10.4:1 on surface, at `outline-offset:
3px`. Sand on blue is only 2.8:1, so the offset keeps the ring on the ground around a blue button. Blue keeps meaning
only "Talos acted".

`.sr-status` is the live-region pattern: a visually hidden `aria-live="polite"` line beside a gauge or chart that
speaks its state word on change (WCAG 4.1.3).

## 7. Motion

| Token           | Value                            | Use                                          |
| --------------- | -------------------------------- | -------------------------------------------- |
| `--dur-fast`    | 150ms                            | hover                                        |
| `--dur-slow`    | 600ms                            | gauge arc changes                            |
| `--dur-pulse`   | 1600ms                           | one acting pulse                             |
| `--pulse-count` | 3                                | 4.8 s, then rests as the still ring          |
| `--dur-scene`   | 900ms                            | a scroll scene settling into its end frame   |
| `--dur-draw`    | 1400ms                           | a line drawing on                            |
| `--dur-rewind`  | 700ms                            | the rewind's playhead sweeping back          |
| `--dur-crash`   | 2600ms                           | the wick, accelerating, clock by the second  |
| `--dur-hold`    | 150ms                            | the held breath before the liquidation       |
| `--dur-punch`   | 240ms                            | the liquidation's last second                |
| `--dur-zoom`    | 1200ms                           | the x-scale between the night and the days   |
| `--dur-beat`    | 180ms                            | one act 2 cut: the line runs to it           |
| `--dur-impact`  | 420ms                            | the plot's punch as the liquidation lands    |
| `--dur-glide`   | 400ms                            | the moved liq line and its tag counting down |
| `--ease-out`    | `cubic-bezier(0.25, 1, 0.5, 1)`  | default (quart out)                          |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | the rewind                                   |
| `--ease-draw`   | `cubic-bezier(0.33, 1, 0.68, 1)` | draw-on                                      |

Transform, opacity and clip only; no bounce, no layout properties.

Duration tokens are read in TypeScript with their units (`app/src/motion.ts` `parseDuration`), because the CSS
minifier rewrites `1400ms` as `1.4s`; a bare `parseFloat` would make every tween last 1.4 ms.

**The story's beats.** The wick is drawn over `--dur-crash` on an accelerating curve, so the fall speeds up and the
clock ticks by the second. The liquidation holds for `--dur-hold`, then its last second lands in `--dur-punch`: the
liq line goes solid muted red, the loss between the entry and the price (from the wick's first minute) flashes red and
settles to an 8% tint, and the cross lands with one spreading ring and a 3% punch of the plot. The zoom out widens the
x-scale over `--dur-zoom` before the days draw on, keeping the night at 17% of the width behind a break mark on the
time axis; the line after the liquidation stays full sand, a sand band rises over the entry and
"+$62 if you were still in (our arithmetic)" fades in over the last fifth of the draw. The rewind zooms back in, then
a blue playhead sweeps left over `--dur-rewind` while the clock counts back and the first run stays at 30% under the
replay. The y-domain fits each step's visible data with 8% headroom and moves with the same tween. While the backup
travels, a blue pulse rides the line from the alarm; when it lands, one blue ring spreads from the landing point and
the liq line glides to its new level over `--dur-slow`, its tag counting down. Scene 5's Monday frame tints the price
above the entry 12% green and the check settles with one green ring. Act 2's climax closes the camera in on the cuts
(`--dur-zoom`, in-out), then plays them as six beats: the line runs to each cut over `--dur-beat`, and Talos's blue
liq lane and the size bar step down together over `--dur-fast` (quart out), the size readout counting to 18%.

**Reduced-motion end-frame contract.** Under `prefers-reduced-motion: reduce` every animated element renders its last
frame and nothing eases: the chart is fully drawn with every marker placed (`PriceChart` forces `progress` to 1), the
pulse is a still blue ring, gauge arcs and the CTA stop transitioning, and a story scene shows its end frame with no
drawing and no rewind. Each pulse beat swells out of the still ring and fades back into it, so the last beat ends on
the ring with no pop. CSS guards in the contrast test keep the pulse finite (`--dur-pulse` x `--pulse-count` at most
5 s, WCAG 2.2.2, never `infinite`), focus sand with an offset of at least 2px, the reduced-motion block naming
`.pulse`, and `PriceChart` forcing progress 1 under reduced motion.

## 8. Do's and Don'ts

- Do use blue only where Talos did something; if it is not an action of Talos, it is not blue.
- Do pair every status colour with a glyph and a word, and every lane with a dash and a label.
- Do set every number, time and address in mono with tabular figures.
- Do keep body copy at or under 68ch.
- Don't use `#000` or `#fff`, gradients, glass, side-stripe borders or drop shadows.
- Don't use italic display type, lowercase tracked mono labels or rule-separated columns (the editorial lane).
- Don't use marble, columns, meanders or statues; the myth is one footer line.
- Don't use em dashes in copy, or the words "safe", "insured", "protected", "guaranteed".
