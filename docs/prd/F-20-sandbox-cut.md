# F-20: Sandbox shows the cut: trim the simulated position after the backup is spent

**Task:** F-20 (B-28, B-25) in `tasks/01-implementation.md` · **Depends on:** F-12, F-11, F-19 · **PR:** [#21](https://github.com/patrick-steve/talos/pull/21)

## What it is

Today the devnet sandbox shows only Move 1: a crash fires a real devnet rescue and the simulated position never
changes. This PR adds Move 2 to the simulation. When the reserve opted in to the shrink (`shrinkOptIn`, the same flag
the real keeper reads) and the alarm fires again after the reserve can no longer pay (`reserve_empty`, `refused_cap` or
`rescue_skipped` with `fee_share`), the keeper cuts 25% of the simulated position's remaining size, at most once per
60 s, moves its simulated liquidation price away, and emits the same `shrunk` event as the real keeper, tagged
`sandbox: true`. No venue call is made: the position and its cut are simulated, the rescue before it is real.

## Why the system needs it

The product is "money first, then size" (`tasks/design/product-truth.md` §1-2). The lanes replay saved 84 of 864
positions only through the cut, yet the crash button shows the top-up alone, and copy has to say "test mode shows
Move 1 only". Judges should see both moves live, in order. Users: judges, the team recording the demo, the frontend
(it renders `shrunk`).

## Scope

**In:**

- `keeper/src/sandbox.ts`: `Sandbox` keeps the current simulated `size` and `liqPx` (start: config values).
  `read()` reports them. New `cut(fraction, mark)` shrinks the size and recomputes `liqPx`, returning
  `{ sizeBefore, sizeAfter, liqPx }`. `crash()` uses the current `liqPx`, so a second crash after a cut lands inside
  the new alarm. `reset()` restores `startPrice`, the config `size` and the config `liqPx`.
- `keeper/src/rescue.ts`: `RescuerDeps.simCut?` (the sandbox's `cut`). `maybeShrink` keeps every existing gate
  (not dry run, `r.params.shrinkOptIn`, `SHRINK_GAP_MS` since the last cut) and, in sandbox mode, calls `simCut`
  with `SHRINK_FRACTION` instead of the agent, then emits `{ type: "shrunk", reserve, fraction, readdedUsdc: 0,
sandbox: true, sizeBefore, sizeAfter, liqPx, note }`. The same constants are reused, not copied. A sandbox still
  gets no agent.
- `keeper/src/main.ts`: pass `simCut: sb.cut` for sandbox positions.
- `tests/unit/keeper-sandbox.test.ts`: the cases under "Done when"; the existing "sandbox never shrinks" test is
  replaced (that behaviour is what changes).
- `docs/sandbox.md`: "Both moves" section (judge button sequence; simulated vs real); fix the "never shrinks"
  paragraph. `docs/keeper.md`: the `shrunk` row gains the sandbox fields.
- `../tasks/marketing/07-from-the-build.md`: row "the crash button now shows money first, then size (simulated cut)",
  with the caveat that the cut is simulated and no live cut has run.

**Out (and where it goes instead):**

- Moving the simulated `liqPx` on a top-up (the credit is real on testnet; the simulated position does not use it):
  follow-up if the demo needs it.
- `sizeBefore`/`sizeAfter` on the real (mainnet) `shrunk` event: follow-up, it needs a position re-read.
- A live cut on Hyperliquid, `agent-check`, the "crash-proof" preset (cut alongside every top-up): B-25, not built.
- Crash button UI and its "test mode" label: frontend (B-32).

## Design

Liquidation after a cut, for the simulated position (maintenance margin and fees ignored, as the sandbox already
does): equity at mark `M` is `size * (M - liqPx)` for a long. A reduce-only cut at `M` keeps that equity; on
isolated margin the real path re-adds the freed margin (`updateIsolatedMargin`), so the whole equity stays behind the
remaining size. Hence, with `k = 1 - SHRINK_FRACTION`:

- long: `liqPx' = M - (M - liqPx) / k`; short: `liqPx' = M + (liqPx - M) / k`; `size' = size * k`.

Each cut widens the distance by 4/3. From a crash at `floor/2` (SOL: 0.7%) the alarm stays crossed after one cut
(0.93%) and two (1.24%), and clears after the third (1.66% > 1.4%), so with the price held the judge sees three cuts,
a minute apart, of 25% of what is left (size 1 -> 0.75 -> 0.5625 -> 0.4219). The rescue's cooldown and caps are the
program's; the sandbox reserve must be set up with `--shrink` and a `maxPerHour` that one rescue uses up
(e.g. equal to `maxPerRescue` plus fee room), so the next alarm is `refused_cap`.

Judge button sequence (documented in `docs/sandbox.md`): reset; crash -> `alarm`, `rescue_sent`, `solana_confirmed`,
`hl_credited`, `margin_added` (Move 1, real); wait out the cooldown with the price held (or press crash again, which
re-sets the MockPrice inside the new alarm) -> `refused_cap` -> `shrunk` (Move 2, simulated); repeats once a minute
until the alarm clears; reset restores everything.

Files touched: `keeper/src/sandbox.ts`, `keeper/src/rescue.ts`, `keeper/src/main.ts`,
`tests/unit/keeper-sandbox.test.ts`, `docs/sandbox.md`, `docs/keeper.md`. No program, SDK or byte-layout change.

## Done when

All in `tests/unit/keeper-sandbox.test.ts` (fakes for chain, price and clock):

- [ ] Backup first: with a funded vault and `shrinkOptIn`, the alarm sends a rescue and does not cut.
- [ ] Cut only after the reserve is spent: an empty vault or a refused cap with `shrinkOptIn` emits `shrunk`; without
      `shrinkOptIn` it does not, and the simulated size is unchanged.
- [ ] Each cut is 25% of the remaining size (1 -> 0.75 -> 0.5625), using `SHRINK_FRACTION`.
- [ ] At most one cut per `SHRINK_GAP_MS`: a second alarm 59 s later does not cut; 60 s later it does.
- [ ] `liqPx` moves away from the mark after a cut (formula above, long and short), and `read()` reports it.
- [ ] A crash after a cut uses the new `liqPx`; reset restores start price, size and `liqPx`.
- [ ] Events arrive in order: `alarm`, `rescue_sent`, ..., `margin_added`, then `refused_cap` (or `reserve_empty`),
      `shrunk` with `sandbox: true`, `fraction`, `sizeBefore`, `sizeAfter`, `liqPx`.
- [ ] No agent method is ever called in sandbox mode, even when one is passed.
- [ ] `DRY_RUN` sends nothing: no set-price transaction, no rescue and no cut.
- [ ] The config gate still refuses a sandbox position on mainnet (existing test still passes).
- [ ] `tests/unit/docs.test.ts` still passes (doc links).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`. `test:program` and `lint:rust` must stay green but nothing in Rust changes. No live
devnet run in this PR (no transactions are sent by the build).

## Risks and open questions

- The liquidation model ignores maintenance margin and fees; it shows the direction and size of the move, not
  Hyperliquid's exact number. Said so in `docs/sandbox.md` and in the event `note`.
- A judge pressing crash again during the rescue cooldown sees nothing until the cooldown ends (program rule, kept).
- The sandbox reserve's caps decide whether the second alarm is a refusal or another rescue; the doc names the
  settings. Re-initialising the deployed devnet reserve with `--shrink` needs the user (no transactions here).

## Plan

Code facts this plan relies on: the Watcher calls `onAlarm` on every crossed tick while not busy (`watch.ts`), so with
the price held the executor sees the alarm again after the cooldown with no new press; `Rescuer.run` sends
`reserve_empty` and `refused_cap` (and `rescue.ts`'s `fee_share` skip) to `maybeShrink` before any price read, so a
stale `MockPrice` never blocks a cut; `SHRINK_FRACTION` and `SHRINK_GAP_MS` are already exported from `rescue.ts`.

### Steps

1. **`keeper/src/sandbox.ts`** (~+20 lines). Add mutable `size` and `liqPx` fields set from config in the constructor
   (`size` default 1, as `read()` uses today). `read()` reports `this.size`, `this.liqPx` and
   `positionValue = this.size * mark`. New `cut = (fraction: number, mark: number) => { sizeBefore, sizeAfter, liqPx }`
   (arrow, so `main.ts` can pass `sb.cut`): `k = 1 - fraction`, long `liqPx = mark - (mark - liqPx) / k`, short
   `liqPx = mark + (liqPx - mark) / k`, `size *= k`, both rounded to 4 decimals for display stability (size to 6).
   `crash()` reads `this.liqPx` instead of `this.s.liqPx`. `reset()` restores `this.size` and `this.liqPx` from
   config, then `setPrice(startPrice)`. No venue or chain call in `cut`.
2. **`keeper/src/rescue.ts`** (~+12 / -3 lines). `RescuerDeps.simCut?: (fraction: number, mark: number) =>
{ sizeBefore: number; sizeAfter: number; liqPx: number }`; update the `sandbox` comment. `maybeShrink`: keep the
   gate `dryRun || !r.params.shrinkOptIn || now() - lastShrink < SHRINK_GAP_MS`; then, if `this.d.sandbox`, return
   unless `simCut` is set, stamp `lastShrink`, call `simCut(SHRINK_FRACTION, ctx.mark)` and emit
   `{ type: "shrunk", reserve, fraction: SHRINK_FRACTION, readdedUsdc: 0, sandbox: true, ...cut, note: SIM_CUT_NOTE }`
   and return, before any `agent` or `hl` use. The real branch keeps its `!agent` check unchanged. One new exported
   const `SIM_CUT_NOTE = "simulated cut: no venue order; liquidation price ignores maintenance margin and fees"`.
3. **`keeper/src/main.ts`** (~+2 / -1 lines). Pass `simCut: sb?.cut` to the `Rescuer`; fix the comment "no top-up and
   no shrink" to "no agent: no top-up; the cut is simulated".
4. **`tests/unit/keeper-sandbox.test.ts`** (~+110 / -10 lines). Extend `sandboxRescue` into a small harness that
   returns the `Rescuer`, the mutable fake reserve, the `Sandbox`, the clock and an `alarm()` helper (reads `sb.read()`
   and calls `onAlarm`), with options `{ vault, mockTime, shrinkOptIn, dryRun, withSimCut }`; the fake `sendRescue`
   sets `reserve.lastRescueTs`, `windowStart` and `windowSpent` like the program, so the second alarm after the
   cooldown is a genuine `refused_cap` (fixture `maxPerHour` = `maxPerRescue` + fee room). Replace the test
   "a sandbox reserve that is empty never shrinks". Cases below.
5. **`docs/sandbox.md`** (~+30 / -3 lines). Fix the "never shrinks" sentence; new `## Both moves` section: setup
   (`--shrink`, `maxPerHour` that one rescue uses up, cooldown), the judge's button sequence (reset; crash -> Move 1
   events; hold the price or press crash again after the cooldown -> `refused_cap` then `shrunk` with
   `sandbox: true`; about three cuts a minute apart from the SOL crash until `alarm_cleared`; reset restores price,
   size and liqPx), the cut formula and its caveat, and a simulated-vs-real list (simulated: the position, its cut
   and liqPx; real: the devnet `rescue`, the CCTP burn and the testnet credit). Update the "A judge" steps.
6. **`docs/keeper.md`** (~1 line). `shrunk` row: add "sandbox: `sandbox: true`, `sizeBefore`, `sizeAfter`, `liqPx`,
   `note`; `readdedUsdc` 0".
7. **`../tasks/marketing/07-from-the-build.md`** (outside the repo, not committed, ~1 row). Row F-20: "the crash
   button now shows money first, then size: a real devnet rescue, then 25% cuts of the simulated position once the
   backup is spent", caveat "the cut is simulated (no venue order, liquidation model ignores maintenance margin and
   fees); no live cut has ever run; the deployed devnet reserve needs re-init with `--shrink` first".
8. Checks: `npm run lint`, `npm run typecheck`, `npm run test:unit` (no rebuild needed; Rust untouched, so
   `test:program` and `lint:rust` only as a final confirmation if time allows).

Independence: 1 and 2 are independent of each other; 3 needs 1 and 2; 4 needs 1-3; 5, 6 and 7 are independent of the
code and of each other. Total about +175 / -17 lines, most of it tests.

### Test cases (tests/unit/keeper-sandbox.test.ts)

1. **Backup first**: funded vault, `shrinkOptIn`: one alarm gives `rescue_sent` ... `margin_added`, no `shrunk`,
   `sb.read()` size still 1.
2. **Cut only after the reserve is spent**: (a) `vault: 0n` with `shrinkOptIn` -> `["reserve_empty", "shrunk"]`;
   (b) after a rescue, advance past the cooldown and alarm again -> `refused_cap`, `shrunk`; (c) same two with
   `shrinkOptIn: false` -> no `shrunk`, size unchanged.
3. **25% of the remaining size**: empty vault, alarms 60 s apart: sizes 1 -> 0.75 -> 0.5625, `fraction ===
SHRINK_FRACTION`, `sizeAfter === sizeBefore * (1 - SHRINK_FRACTION)`.
4. **At most once per `SHRINK_GAP_MS`**: second alarm at `SHRINK_GAP_MS - 1000` does not cut, at `SHRINK_GAP_MS`
   it does.
5. **liqPx moves away**: `cut` on LONG and SHORT sandboxes at the crash mark matches the formula, the distance to the
   mark grows by 4/3, and `read().pos.liqPx` reports it; the third SOL cut from the crash price clears the alarm
   (`decide(...).rescue === false`) while the first two do not.
6. **Crash after a cut uses the new liqPx; reset restores**: crash price after a cut is
   `round4(newLiq * (1 + floor/2))`; `reset()` gives price 75, size 1, liqPx 60.
7. **Events in order**: Watcher + Rescuer + Sandbox over fakes, ticks driven by the fake clock: types filtered to
   the rescue/cut set equal `["alarm", "rescue_sent", "solana_confirmed", "hl_credited", "margin_added",
"refused_cap", "shrunk"]`; the `shrunk` event has `sandbox: true`, `fraction`, `sizeBefore`, `sizeAfter`,
   `liqPx`, `readdedUsdc: 0`.
8. **No agent call in sandbox mode**: across cases 2-7 the passed fake agent's `agentCalls` stays `[]` and
   `hl.position` is never called by the cut.
9. **DRY_RUN sends nothing**: dry-run Rescuer with an empty vault and `shrinkOptIn`: no `sendRescue`, no `shrunk`,
   size unchanged; dry-run Sandbox presses send no set-price (existing test kept).
10. **Mainnet still refuses sandbox**: existing config-gate test unchanged and passing.
11. **Doc links**: `tests/unit/docs.test.ts` unchanged and passing (new section has no broken links).

Guards: a sandbox Rescuer without `simCut` never cuts and never falls through to an agent; the real (non-sandbox)
shrink tests elsewhere stay green unchanged (the `!agent` branch is untouched).
