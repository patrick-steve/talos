# Design brief: Talos landing page (impeccable shape, awaiting confirmation)

Copy source: `tasks/marketing/08-landing-page.md` (outside this repo) (hook A, section copy, checker states).
Context: [PRODUCT.md](PRODUCT.md). Visual probes skipped: this harness has no native image generation.

## 1. Feature summary

The public front door of the Talos hackathon submission. It must make a judge understand the product in one screen, let them test it on their own (or a sample) history with "Would Talos have saved you?", and show proof (Oct 10 replay, measured transfers, live crash button) without overstating anything.

## 2. Primary user action

Paste a Hyperliquid address and run **Would Talos have saved you?** Secondary: open the test-mode crash button. Everything else supports these two.

## 3. Design direction

- **Palette (user-chosen):** charcoal `#1e1e1c` (ground), sand `#d8cbb3` (text, lines, the shield's metal), electric blue `#2f6bff` (Talos acting: CTAs, the rescue path, "saved"). Implemented in OKLCH with tinted neutrals: a charcoal ramp (surface, raised, line) and a sand ramp (primary text, secondary text, faint rules). Status colours, used only for outcomes: **green for "saved"** (founder's choice, Nov 27), a muted brick for "liquidated", and a dim sand for "too fast"; every status also has an icon and a word. Blue stays "Talos acted" (the rescue path, CTAs), green is "the position survived".
- **Colour strategy: Restrained.** Charcoal and sand carry the page; electric blue stays under ~10% and appears **only where Talos does something** (CTA, rescue line, saved marks). So blue on the page always means "the guardian moved".
- **Scene sentence:** a judge on a laptop in the evening, one tab among fifty submissions, reading fast and skeptical; a dark, warm, low-glare page with one live blue signal reads as calm confidence, not crypto noise.
- **Anchors:** a precision instrument (Teenage Engineering product pages: mono labels, exact numbers, generous dark space); a Braun / ship's barometer dial (one round gauge as the hero object); an editorial broadsheet for the serif headlines (FT Weekend) so the honesty copy reads as journalism, not marketing.
- **Type:** a sharp, high-contrast serif for headlines; a clean grotesk for body; monospace for every number, timestamp and address. Scale ratio ≥ 1.25.

## 4. Scope

High-fi, one page (with the checker inline), shipped-quality React component tree in `talos/app/`, responsive. Built across F-20 (tokens, shield gauge, shell) and F-22 (landing + checker); the crash page is F-21.

## 5. Layout strategy

Single column story with a two-column hero, generous vertical rhythm that tightens in the proof sections.

1. **Hero (two columns, fills first viewport).** Left: headline "You were right. You still got liquidated.", subline, the address input + **Would Talos have saved you?** button, the read-only reassurance, and "No address? See a real crash replay". Right: the **shield gauge** idling (sand ring = reserve, inner ring drifting toward the liquidation mark, then a blue pulse pushes it back). A 3-step "How this check works" line sits directly under the input, small, before any paste.
2. **Checker results (inline, expands under the hero; no modal).** Summary sentence, then a vertical timeline of the visitor's liquidations, newest first, each a row with a mini price trace (alarm, backup lands, real liquidation) and its outcome tag. Expandable methodology. Share card button.
3. **How it works.** Three steps arranged around the rescue rail (wallet → Circle → Hyperliquid), not three identical cards.
4. **Oct 10 replay.** The four-lane race as horizontal mono counters/bars; the honest reading in two lines; simulation footer always visible.
5. **Measured so far.** Three plain rows with n and links (8.5 s mainnet n=1; ~1.1 s devnet to Solana confirm, credit open; ≥17 s warning in replay). Not a hero-metric block.
6. **Push the button, not take the car.** Keeper can / can't / you can, as three tight lists; the limits box in plain view.
7. **Try it yourself.** One wide band: "Crash the price. Watch Talos move." with the button into /sandbox.
8. **For wallets.** The 10-line SDK snippet, mono, with one line of context.
9. **Four short answers.** Q/A list.
10. **Footer.** "Wicked, not rekt.", the Talos myth line, links, unaudited / not affiliated notice.

## 6. Key states (checker)

- **Before paste:** input, 3-step explainer visible, sample link.
- **Validating:** inline error under input for non-addresses (no toast, no modal).
- **Loading:** shield spinner with three real step lines ticking; reassurance after 10 s.
- **Results:** summary + timeline; outcomes saved / shrunk instead / too fast / couldn't check.
- **No liquidations:** "No liquidations found. Nice." + the labelled Oct 10 SOL 10x sample (21:12:29 → 21:12:41 → 21:14:21).
- **Lookup failed:** retry + sample link.
- **Reduced motion:** gauge static, race shows final counts, timeline appears without transitions.

## 7. Interaction model

Paste or type → Enter/click → results expand below and the page scrolls to the summary with focus moved to it (announced via live region). Each result row expands for its detail chart. "How?" toggles the methodology. Share opens a native share / copy-image fallback. Nav links smooth-scroll to sections; the crash CTA routes to /sandbox.

## 8. Content requirements

All copy from 08-landing-page.md sections 2 and 3, with its rules (never 7 / 7.4 s, never "credited in 1 s", never "safe/audited", always "simulation" on replay numbers). `[BUILD:]` facts (history window, price source/resolution, horizon, domain) are decided when the checker is built.

## 9. Recommended references

spatial-design.md, typography.md, color-and-contrast.md, motion-design.md (gauge + race, reduced motion), interaction-design.md (checker form, states), ux-writing.md, responsive-design.md.

## 10. Open questions

1. Is electric blue also the "saved" colour (recommended: yes, so blue = Talos acted), with brick only for "liquidated"?
2. Serif choice: a free web font that fits "bronze instrument" (to pick at build: e.g. a sharp transitional serif) vs. using only grotesk + mono.
3. Checker data: which public endpoint gives an address's past liquidations and the price path around them, at what resolution and window. Decided in F-22's PRD.
