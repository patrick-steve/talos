# F-20: Sandbox shows the cut: trim the simulated position after the backup is spent

**Task:** F-20 (B-28, B-25) in `tasks/01-implementation.md` · **Depends on:** F-12, F-11, F-19 · **PR:** <#, filled at ship>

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
