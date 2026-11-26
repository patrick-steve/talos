# F-07: Oct 10 same-capital lanes replay

**Task:** F-07 (B-40, data only) in `tasks/01-implementation.md` · **Depends on:** F-03 · **PR:** <#, filled at ship>

## What it is

A replay of the Oct 10, 2025 crash that gives every position the same money, 3 times its initial margin, and asks
what happens if that money waits in different places. Four lanes: `none` (1x on the venue, 2x idle in the wallet),
`static` (all 3x parked on the venue), `rescueOnly` (1x on the venue, 2x in the Talos reserve, sent at the alarm and
credited 12 s later) and `talos` (the rescue, then an opt-in 25% shrink at most once a minute once the reserve is
spent). The output is the data for the pitch chart and an honest table.

## Why the system needs it

F-03 shows the alarm fires in time; it does not show what the money then does. Judges will ask "why not just post
more margin?". This replay answers with numbers: the rescue alone protects exactly as well as parked margin (84 = 84 of
864), the difference is that the money stays in the trader's Solana wallet, and getting to zero liquidations needs the
shrink, which costs size. The frontend chart (B-40 rendering) reads `sim/out/oct10-lanes.json`.

## Scope

**In:**

- `sim/klines.ts`: the Binance 1 s kline download and cache, moved out of `sim/oct10-alarm.ts` (F-03) so both replays
  share it. `sim/oct10-alarm.ts` imports it; its output does not change.
- `sim/lanes.ts`: pure, exported `runLane(lane, data, entryIdx, side, lev, coin, record?)` plus its constants and types.
- `sim/oct10-lanes.ts`: thin CLI that loops coins x leverage x side x entries, prints the table, and writes
  `sim/out/oct10-lanes.json` (committed: summary, totals, two featured timelines).
- `tests/unit/lanes.test.ts`: lane mechanics on synthetic price paths.
- `docs/oct10-replay.md`, linked from `docs/alarm.md` (replacing its "lanes replay (F-07)" forward reference).

**Out (and where it goes instead):**

- The chart itself (PNG and animation): frontend, B-40 rendering.
- Out-of-sample recalibration, funding, Circle fast-allowance limits, keeper downtime: caveats in the doc, not modelled.
- Keeper shrink execution against the venue: F-11.

## Design

Logic, constants and event names ported unchanged from `margin-reserve/sim/oct10-lanes.ts`; the only renames are lane
`soterp` -> `talos` (also the JSON key) and Soterp -> Talos in comments and output.

| File                       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sim/klines.ts`            | `loadKlines(sym): Promise<{lo, hi, cl}>`, `START`, `END`, `MAINT` (moved from `oct10-alarm.ts` with their Binance and Hyperliquid margining links). Cache `sim/data/<SYM>_1s_oct10.json` (ignored)                                                                                                                                                                                                                                                                                         |
| `sim/lanes.ts`             | `Lane`, `LaneResult {liquidated, liqT, rescues, shrinks, finalExposure, events}`, `runLane`. Constants: `RESERVE_X = 2`, `LAND_SECS = 1 + ceil(TAU_FAST_SECS + 2)` = 12, `TAKER = 0.00045`, `SLIP = 0.0005`, `HORIZON_SECS = 6 h`, `SHRINK_FRACTION = 0.25`, `SHRINK_COOLDOWN_SECS = 60`, fees `1e-4` (Circle fast fee, 1 bp) and `0.25` USDC (forwarder). $1,000 notional; liquidation on each second's adverse extreme; keeper decides on closes via `decide()`, counting in-flight USDC |
| `sim/oct10-lanes.ts`       | Entries every 300 s, 10x/20x, long/short, SOL/BTC/ETH. Featured: first SOL 20x long where `none` is liquidated and `talos` survives (`featured`), and first SOL 10x long saved by the rescue alone (`featuredRescue`). Typed output instead of the prototype's `any`                                                                                                                                                                                                                       |
| `sim/out/oct10-lanes.json` | `{meta, summary[{coin, lev, side, n, liquidated{none, static, rescueOnly, talos}, shrunkButSurvived, avgExposureAfterShrink}], totals, featured, featuredRescue}`; featured = series `close`/`low` from 30 min before the bare liquidation, per-lane events with relative `t` and ISO `time` (~150 KB)                                                                                                                                                                                     |
| `docs/oct10-replay.md`     | Setup, caveats (in-sample floors, spot as a proxy for the mark, no funding / fast allowance / keeper downtime), the table, the honest reading, featured timelines, reproduce command                                                                                                                                                                                                                                                                                                       |

Run: `npx tsx sim/oct10-lanes.ts` (documented; no npm script). Data: download, or copy `margin-reserve/sim/data/*.json`.

## Done when

- [ ] A steady fall liquidates a long in `none` but not in `static` (`tests/unit/lanes.test.ts`).
- [ ] In `rescueOnly` the reserve is sent once at the alarm and margin rises exactly `LAND_SECS` later, net of the
      1 bp + 0.25 USDC fees; `rescue_landed.t - alarm_rescue_sent.t === LAND_SECS` (`tests/unit/lanes.test.ts`).
- [ ] `talos` shrinks only after the reserve is spent and landed, never twice within 60 s, each by 25% of current
      size; `rescueOnly` never shrinks (`tests/unit/lanes.test.ts`).
- [ ] Same capital: initial venue margin + reserve equals 3 x m0 in `static`, `rescueOnly` and `talos`; `none` uses
      1 x m0 only; no lane mutates its input (`tests/unit/lanes.test.ts`).
- [ ] Short side mirrors long on a steady rise (`tests/unit/lanes.test.ts`).
- [ ] `npx tsx sim/oct10-lanes.ts` reproduces the prototype: 864 positions; liquidated none 375, static 84,
      rescueOnly 84, talos 0; shrink survivors keep 27-75% of size; featured SOL 20x long 18:00 and SOL 10x long
      21:00 (alarm 21:12:29, landed 21:12:41, ~100 s before the bare liquidation at 21:14:21). Output in the PR and
      `docs/oct10-replay.md`; any difference explained before code changes.
- [ ] `npx tsx sim/oct10-alarm.ts` still prints 124 / 84 / 167 liquidated for SOL / BTC / ETH after the kline move.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`. `test:program` and `lint:rust` stay green (untouched). Feature-specific: the two
replay runs above.

## Risks and open questions

- Binance may block the download; fall back to the prototype's cached data and say so in the PR.
- Results are in-sample (floors calibrated on this day) and spot is not the perp mark; the doc says so up front.
- The shrink realises losses at the 25% slice; "survives at 18% of size" is a real cost and is shown, not hidden.
- Committing ~150 KB of JSON: acceptable as chart input; the `.so`/data rules don't cover it.
