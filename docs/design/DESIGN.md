---
name: Talos
description: A bronze guardian that speaks like an instrument. One round shield is the logo and the gauge.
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
---

# Design System: Talos

What is implemented in `app/` as of F-21. The single source of every value is
[app/src/tokens.css](../../app/src/tokens.css); this file describes it. Hex in the frontmatter is for tools; the OKLCH
values below are canonical. Product context: [PRODUCT.md](PRODUCT.md). Story and copy rules:
[landing-story.md](landing-story.md), [landing-brief.md](landing-brief.md).

## 1. Overview: The Bronze Instrument

Watchful, precise, honest. A dark, warm, low-glare page (a judge reading fast in the evening, one tab among fifty)
where charcoal and sand carry everything and one electric blue appears only where Talos does something. The brand and
the product are the same object: a round Greek shield whose rim opens at 12 o'clock for a sharp index mark. As the logo
it is drawn in sand; as the gauge the rim is the reserve, the inner ring the distance to liquidation, and the index mark
the liquidation line.

- Colour strategy: Restrained. Tinted neutrals plus one accent under about 10% of a page.
- Layout: left-aligned, asymmetric two-column hero; generous section rhythm (`clamp(48px, 9vw, 112px)`) and tight
  groupings inside; body measure 68ch; page gutter `clamp(16px, 5vw, 64px)`, max width 76rem.
- Motion: one meaning, one move. The blue pulse when Talos acts (transform and opacity only, quart-out). Under
  `prefers-reduced-motion` it becomes a still blue ring and arcs stop transitioning.
- Anti-references: crypto neon on black, gradient blobs, marble and columns, hero-metric templates, card grids,
  fear-selling red.

## 2. Colors: The Charcoal and Sand Palette

| Token       | OKLCH                         | Hex       | Means                                                     |
| ----------- | ----------------------------- | --------- | --------------------------------------------------------- |
| `--surface` | `oklch(23.43% 0.0038 106.7)`  | `#1e1e1c` | The ground                                                |
| `--raised`  | `oklch(26.8% 0.0045 100)`     | `#262624` | A band that sits forward (depth by lightness, no shadow)  |
| `--line`    | `oklch(36% 0.008 90)`         | `#3f3d38` | Ring tracks, swatch borders (decorative)                  |
| `--text`    | `oklch(84.64% 0.0355 82.9)`   | `#d8cbb3` | Words, the price line, the reserve, the index mark        |
| `--text-2`  | `oklch(72% 0.03 82)`          | `#aea390` | Secondary words, readings                                 |
| `--rule`    | `oklch(48% 0.02 82)`          | `#635d51` | Faint marks, never text (decorative)                      |
| `--act`     | `oklch(58.06% 0.2289 263.86)` | `#2f6bff` | Talos acted: CTAs, alarm, backup path, cuts, pulse, focus |
| `--act-ink` | `oklch(17% 0.02 264)`         | `#0b0f18` | Label on blue, large bold text only                       |
| `--open`    | `oklch(74% 0.11 150)`         | `#76be86` | Still open, saved                                         |
| `--liq`     | `oklch(65.5% 0.105 33)`       | `#c87866` | Liquidated                                                |
| `--fast`    | `oklch(65% 0.025 82)`         | `#978e7e` | Too fast, the honest limit                                |

Neutrals lean toward the sand hue (82-107), so charcoal and sand read as one material. All values are inside sRGB.
`tests/unit/app-contrast.test.ts` converts each token and asserts WCAG AA on both grounds: text, text-2, open, liq and
fast at 4.5:1 or better (lowest: liq on raised, 4.57), act at 3:1 as a UI mark (3.71 on surface, 3.37 on raised).
Blue is never body text. No ink reaches 4.5:1 on `#2f6bff` short of black, so the button label is 21px bold (WCAG
large text) in `--act-ink` at 4.25:1. The pair list is kept by hand: every new colour pairing must be
added to `PAIRS` in the test.

## 3. Typography: Serif Headlines, Grotesk Words, Mono Numbers

- **Gloock** (display, title; 400 only): a sharp, high-contrast serif with heavy wedge serifs. It reads like a carved
  instrument maker's plate, not a magazine. Never italic.
- **Schibsted Grotesk** (body, lead, labels; 400 and 700): a newspaper grotesk with a firm, plain voice for honest
  copy.
- **JetBrains Mono** (400, `tabular-nums`): every number, time, hex and address.

Picked against impeccable's reflex-reject list (no Fraunces, Inter, Plex, Space, DM or Instrument families).
Self-hosted from `@fontsource` (latin subset, woff2, `font-display: swap`); only these four files are imported.

Scale: major third (1.25) from a 17px body: `--step--1` 0.85rem, `--step-0` 1.0625rem, `--step-1` 1.328rem,
`--step-2` 1.66rem, `--step-3` 2.075rem, then two fluid display steps: `--step-4` `clamp(2.594rem, 1.9rem + 1.8vw,
3.5rem)` and `--step-5` `clamp(3.242rem, 1.6rem + 4.4vw, 5.5rem)`. Adjacent steps stay at least 1.25 apart at every
width. Light-on-dark compensation: body line-height 1.6 and 0.01em tracking. Headings use `text-wrap: balance`, body
`text-wrap: pretty`.

## 4. Elevation

Flat. Depth comes from lightness only: `--surface` for the page, `--raised` for a full-bleed band (painted with a
`box-shadow` spread and clipped, so it never widens the page). No drop shadows, no blur, no glass.

## 5. Components

- **Button (primary)**: `--act` fill, `--act-ink` label at 21px bold, radius 6px, padding 16px 24px. Hover lifts 2px
  (150ms quart-out); focus is a 3px `--act` outline offset 3px, as on every focusable element.
- **ShieldLogo** (`app/src/ShieldLogo.tsx`): 200x200 viewBox, `currentColor`. Rim r=82 stroke 16 with a 20deg opening
  at the top, inner ring r=52 stroke 7, boss r=20, and a triangular index mark in the opening. `role="img"`,
  `aria-label="Talos"`; `decorative` makes it `aria-hidden` where a visible "Talos" sits beside it.
- **ShieldGauge** (`app/src/ShieldGauge.tsx`, `<ShieldGauge value reserve state/>`): the same drawing. Rim arc =
  `reserve` in `--text` over a `--line` track; inner arc = `value` (distance to liquidation) in the state colour; the
  boss takes the state colour; the index mark stays sand (a danger line, not death). States: `watching` (`--text-2`,
  open circle), `acting` (`--act`, up arrow, blue pulse ring), `saved` (`--open`, check), `liquidated` (`--liq`,
  cross). Under the circle: glyph and word in 700 grotesk, then the reading in mono. The figure is `role="img"` with
  an `aria-label` such as "Talos gauge: 40% from liquidation, reserve 75%, Talos acting"; geometry and label come from
  the pure helpers in `app/src/gauge.ts`.
- **Swatch**: a 44px disc (the shield's circle again) with a 1px `--line` border, token name in mono, meaning in
  `--text-2`, hex in mono.

Motion tokens: `--dur-fast` 150ms, `--dur-slow` 600ms (arc changes), `--dur-pulse` 1800ms, `--ease-out`
`cubic-bezier(0.25, 1, 0.5, 1)`. No bounce, no layout properties animated.

## 6. Do's and Don'ts

- Do use blue only where Talos did something; if it is not an action of Talos, it is not blue.
- Do pair every status colour with a glyph and a word.
- Do set every number, time and address in mono with tabular figures.
- Do keep body copy at or under 68ch.
- Don't use `#000` or `#fff`, gradients, glass, side-stripe borders or drop shadows.
- Don't use italic display type, lowercase tracked mono labels or rule-separated columns (the editorial lane).
- Don't use marble, columns, meanders or statues; the myth is one footer line.
- Don't use em dashes in copy, or the words "safe", "insured", "protected", "guaranteed".
