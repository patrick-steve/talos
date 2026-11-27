# F-28: Talos terminal, the product screen at /sandbox

**Task:** F-28 in `tasks/01-implementation.md` (B-28, B-32) · **Depends on:** F-27 (#29), F-24 (#26) · **PR:**
<filled at ship>

## What it is

`/sandbox` becomes the Talos terminal, in the landing's look (flat black, the floating pill nav). One screen shows the
test position (mark price, liquidation, alarm, size, distance to liquidation) with a live chart of the last three
minutes and the alarm and liquidation lines; the backup as the program holds it (vault, most per rescue, what the hour
still allows, trims on or off, and on testnet what Hyperliquid will still credit); Crash and Reset; and the rescue as
it arrives: Solana, Circle and Hyperliquid stops with their explorer links, a stopwatch from the keeper's own stamps,
the honest end state, and the keeper's steps as a log. Simulated parts are labelled; every number comes from the
keeper's stream.

## Why the system needs it

The old `/sandbox` page told the rescue in an overlay and did not show the position's price, the alarm line or the
backup. A judge who presses Crash should see the whole loop on one screen: the price reaching the alarm, Talos acting,
the money moving on real devnet rails, and what is left of the backup. The landing's "Crash it yourself" section links
here for the live run. Users: judges and traders trying Talos before they set a backup.

## Scope

**In:**

- `keeper/src/rescue.ts`: `Rescuer.backup(reserve)` reads the reserve and vault and emits a `backup` event
  (`vault`, `maxPerRescue`, `maxPerHour`, `hourlyLeft`, `shrinkOptIn`, `paused`, and `testnetLifetimeLeft` on
  testnet) only when it changed. `keeper/src/main.ts` calls it at start and every 15 s; `onAlarm` calls it after
  each attempt. `keeper/src/events.ts` adds the type; `docs/keeper.md` documents it.
- `app/src/sandbox/state.ts`: the reducer keeps the last 180 marks and the alarm price from ticks, the backup from
  `backup` events, the coin from `watching`, and a log of up to 40 steps (`describe()`), each with its own explorer
  link; a step repeated tick after tick is one line with a count.
- `app/src/sandbox/Terminal.tsx` and `terminal.css` replace `Sandbox.tsx`, `Moment.tsx` and `sandbox.css`;
  `app/src/main.tsx` routes `/sandbox` to it.
- The landing's links to `/sandbox` say "Talos terminal"; `docs/sandbox.md` describes the screen.
- Tests: `tests/unit/keeper-rescue.test.ts` (the `backup` event), `tests/unit/sandbox-state.test.ts` (marks, backup,
  log, repeats, links).

**Out (and where it goes instead):**

- A terminal for a trader's own real position (live reserve, mainnet): later; the screen reads one keeper stream.
- Restyling `/check.html`: its own task.
- Redeploying the keeper and the Azure box: needed for the `backup` event to appear live; done after merge, with the
  user.

## Design

- Palette and type as the landing's lower page: `#000`, cards `#181818`, lines `#272727`, blue `#4c7dff` for Talos,
  red for liquidation, green for done, amber for the alarm line and the "simulated" label. Mona Sans and Geist Mono.
- The chart sizes its SVG to its own pixel width (ResizeObserver), so labels stay 12 px at any width. Its scale spans
  the marks, the alarm and the liquidation line.
- Distance to liquidation reads against a fixed 10%, so a position 2% away shows nearly empty and red however the page
  was opened.
- The backup card shows a skeleton and "Waiting for the keeper's reading of your reserve" until the first `backup`
  event; a keeper without it (the one deployed before this PR) leaves it there.
- The stopwatch is a component keyed by the moment's latest step, so it restarts from each step's own stamp.
- Reduced motion: no log entrance, no shimmer, no transitions.

## Done when

- [x] The keeper emits `backup` once per change, with the testnet field only on testnet (`keeper-rescue.test.ts`).
- [x] Ticks fill a capped price history and the alarm price; a backup snapshot reads 6-decimal strings as USDC; the
      log tells alarm, sent and confirmed in order with times from the alarm and each step's own link; repeats are
      one line with a count (`sandbox-state.test.ts`).
- [x] On the live devnet stream the page connects, shows the position, the replayed history in the log with working
      Solana and Iris links, and has no console errors or sideways scroll at 2560 and 390 px (manual, Playwright).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`. No program change.

## Risks and open questions

- Crash was not pressed while building: it runs a real devnet rescue from the shared reserve (about 10 USDC per
  rescue, about 10.48 USDC left on Nov 27). The flow is covered by the reducer tests on the recorded stream.
- The test position's side is not in the stream, so the card says "SOL perp", not "long".
- Mona Sans and Geist Mono load from Google Fonts, as on the landing.
