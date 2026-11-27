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
- [x] `tests/unit/app-contrast.test.ts` and the dashboard model tests pass unchanged.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- The meter's 10% scale reads as "full" for any position further than 10% from liquidation; the number above it is
  the exact value.
