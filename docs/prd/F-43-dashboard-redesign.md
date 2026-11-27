# F-43: Dashboard redesign

**Task:** B-32 in tasks/01-implementation.md · **Depends on:** F-37, F-41 · **PR:** <#, filled at ship>

## What it is

The same /dashboard, laid out so a trader answers "am I safe?" at a glance. Each reserve card leads with two panels
side by side: **Position** (the distance to liquidation as a big number, a meter with the alarm marked on it, then
mark, alarm and liquidation) and **Backup on Solana** (the USDC ready to send as a big number, then its limits, with
the caps notice and "Raise caps to backup" inside the panel). Under them the rescue log, then one action bar:
withdraw (with a Max button inside the field), Pause or Resume, Add backup. "Bring USDC back to Solana" becomes two
columns: what it does, and the action.

## Why the system needs it

The F-37 card was one narrow column of 20 lines in the same weight: the distance to liquidation sat in the fourth
tile, the caps warning floated beside a misaligned button, and the withdraw field and its button had different
heights. Judges and traders land here at the end of the protect flow.

## Scope

**In:**

- `app/src/dashboard/Dashboard.tsx`: the reserve card's markup and the sweep card's layout. No logic, state, data or
  wording of facts changes; every number still comes from the chain or the keeper.
- `app/src/dashboard/dashboard.css`: the new layout; 1120 px wide on desktop, one column under 900 px, full-width
  controls under 640 px, nothing past the screen at 320 px.
- `app/src/onboard/Nav.tsx` + `onboard.css`: the network pill reads "testnet · devnet" under 480 px and "devnet"
  under 360 px. It overflowed the screen on phones on /app and /dashboard.
- A disabled primary button looks disabled (grey), not a dim blue.

**Out (and where it goes instead):**

- The terminal (/sandbox) and /app layouts: unchanged.
- The nav links are still hidden under 760 px (existing behaviour; a phone menu is its own feature).

## Design

- Meter: the bar is the distance to liquidation against a fixed 10% (as /sandbox does); the amber tick is the alarm's
  distance from liquidation on the same scale. Amber bar and an amber line of text once the price is past the alarm;
  colour is never the only signal.
- Panels share one style (black ground, 1 px line, 12 px radius), one heading style (12 px mono caps), tabular
  figures everywhere. The two panels stretch to the same height; the position's stats sit at its foot.
- Links draw their underline on hover; buttons keep the terminal's press. All controls are 44 px tall.

## Plan

1. `app/src/dashboard/Dashboard.tsx`: reserve card in header / panels / log / action bar; sweep card in two columns.
2. `app/src/dashboard/dashboard.css`: the layout above.
3. `app/src/onboard/Nav.tsx`, `app/src/onboard/onboard.css`: short network pill on phones.

## Done when

- [x] Every fact the F-37 card showed is still on the card (backup, alarm on Solana, per rescue, per hour and what is
      left, trims, Hyperliquid and reserve links, mark, liquidation, distance, keeper's alarm, rescue log).
- [x] Withdraw, Withdraw all (now Max), Pause/Resume, Add backup and Raise caps keep their handlers.
- [x] No horizontal scroll at 1440, 1024, 768, 390 and 320 (checked in a browser against the live devnet keeper with a
      view-only wallet).
- [x] The dashboard model tests pass unchanged. (`tests/unit/app-contrast.test.ts` checks only `tokens.css`, not the
      terminal's `--tm-*` colours, so the new pairs were checked by hand: muted on black 7.6:1, the field edge 4.5:1,
      the disabled button's label 5.2:1.)

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- The meter's scale is 10%, or 1.5x the alarm's distance when that is larger, so a position far from liquidation
  reads as full; the number above it is the exact value.

## Review

One adversarial pass. Fixed:

- New status lines claimed more than the reading shows ("the keeper is acting" while paused, in dry run or with an
  empty vault; "ready to send" while paused). The line now says only "Clear of the alarm." / "Past the alarm." (and
  "rescues are paused" when they are); whether the keeper sends is the badge's and the log's to say. Nothing shows
  without a fresh tick, so it never contradicts the keeper note above it.
- Fact wording restored from F-37: "reduce-only" in Trims, "Keeper's alarm" next to "Alarm on Solana", the caps
  notice and the withdraw hint.
- The Max button sat inside the `<label>` (invalid; it joined the input's name): the label now points at the input
  with `htmlFor`.
- Links had no underline at rest (the success link sat at about 1:1 against its green line): underlines are back.
- The field edge used an undefined token and fell back to 1.6:1: it is #767676 (4.5:1 on black).
- Negative distance gave a negative width, and an alarm further than 10% pinned the tick to the end: clamped, and
  the scale widens to fit the alarm.
- A six-figure backup overflowed the panel at 320 px: the big number shrinks and wraps.
- Duplicate form landmarks with one name: the form has no label, so it is not a landmark.
- A double focus ring when Max had focus: the field's ring shows only when the input has focus.
- The sweep form's stray top rule, the duplicated "round two" CSS and dead rules: removed; the error line reuses
  `Alert`.

Rejected: the "alarm" label overhangs the meter by a few pixels when the tick sits at either end. It stays inside the
panel's padding.
