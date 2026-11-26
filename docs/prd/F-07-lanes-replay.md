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

## Plan

Steps in order. Step 2 needs only `MAINT` from step 1 (write that export first); 3 needs 2; 4 needs 1 and 2; 6 needs 5. Steps 3 and 4 are independent of each other, as are 6 and 7 once 5 is done.

1. **Move the kline loader** (~45 lines new, ~-40 in `oct10-alarm.ts`). Create `sim/klines.ts` with `START`, `END`,
   `MAINT` (with the margining link), `Kline`, `KLINE_LIMIT` and `loadKlines(sym)` (cache `sim/data/<SYM>_1s_oct10.json`,
   carry-forward fill), cut verbatim from `sim/oct10-alarm.ts`. `oct10-alarm.ts` imports `loadKlines`, `MAINT`,
   `START`; everything else unchanged. Run `npx tsx sim/oct10-alarm.ts SOLUSDT|BTCUSDT|ETHUSDT`: 124 / 84 / 167.
   Data: try the Binance download; if blocked, copy `margin-reserve/sim/data/*.json` (ignored) and note it in the PR.
2. **`sim/lanes.ts`** (~60 lines). Header comment from the prototype (four lanes, same capital), Soterp -> Talos.
   Exports `Lane = "none" | "static" | "rescueOnly" | "talos"`, `LANES`, `Klines = {lo, hi, cl}`, `LaneEvent {t, kind}`,
   `LaneResult`, constants `RESERVE_X`, `LAND_SECS = 1 + ceil(TAU_FAST_SECS + 2)` (imported from the SDK instead of
   the literal 8.4; same 12), `TAKER`, `SLIP`, `HORIZON_SECS`, `WARMUP_SECS = 3600`, `NOTIONAL = 1000`,
   `SHRINK_FRACTION = 0.25`, `SHRINK_COOLDOWN_SECS = 60`, `CCTP_FAST_FEE = 1e-4`, `FORWARD_FEE_USDC = 0.25` (each with
   a source link), and `runLane(lane, d, e, side, lev, coin, record = false)` with the prototype's loop line for line.
   `MAINT` comes from `sim/klines.ts`. Pure: reads `d`, never writes it.
3. **`tests/unit/lanes.test.ts`** (~90 lines, one test per Done-when item plus guards). Synthetic paths built in the
   test: `flat(n, p)`, `ramp(n, p0, pctPerSec)` returning `{lo, hi, cl}` with `lo = hi = cl`; coin `SOL`, entry 0.
   - _steady fall_: SOL 20x long on a 0.01%/s fall for 1 h: `none` liquidated, `static` not (or liquidated strictly
     later); `liqT` set only when `liquidated`.
   - _rescue lands LAND_SECS later, net of fees_: `rescueOnly` with `record` on a fall that trips the alarm, then
     flat: exactly one `alarm_rescue_sent` and one `rescue_landed`, `landed.t - sent.t === LAND_SECS`,
     `rescues === 1`. Fees: with `m = m0 + RESERVE_X * m0 * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC` the edge is
     `px* = (q * P0 - m) / (q * (1 - mm))`; a jump after the landing to `px* * (1 + 1e-6)` survives and to
     `px* * (1 - 1e-6)` is liquidated, which pins the net amount without exposing internal state.
   - _shrink rules_: `talos` on a long fall: first `shrink_25` strictly after `rescue_landed`; consecutive shrink
     times differ by >= 60; `finalExposure` (if survived) equals `0.75 ** shrinks` within 1e-12; `rescueOnly` on the
     same path has `shrinks === 0` and no `shrink_25` event.
   - _same capital_: the same edge formula with `m = 3 * m0` decides `static` (jump just above survives, just below
     liquidates) and with `m = m0` decides `none`; `rescueOnly`/`talos` hold `RESERVE_X * m0` off-venue (shown by the
     fees test). No mutation: `assert.deepEqual` of a deep copy of the input after every lane.
   - _short mirrors long_: the steady rise gives the short the same outcomes and event kinds as the long on the fall.
   - _guards_: flat path, no lane fires an alarm; a path shorter than the horizon ends cleanly; `none` and `static`
     never record rescue or shrink events.
4. **`sim/oct10-lanes.ts`** (~70 lines). Thin CLI: loops SOL/BTC/ETH x 10/20 x long/short x entries every 300 s,
   calls `loadKlines` and `runLane`, prints the table, picks `featured` (first SOL 20x long: `none` liquidated,
   `talos` survives with a rescue) and `featuredRescue` (first SOL 10x long saved with no shrink), writes
   `sim/out/oct10-lanes.json` with typed `LanesOut`. Logic and selection identical to the prototype.
5. **Run and commit data** (no code; needs 4). `npx tsx sim/oct10-lanes.ts`: confirm 864; 375 / 84 / 84 / 0; featured SOL 20x
   long 18:00 and SOL 10x long 21:00 with alarm 21:12:29, landed 21:12:41, bare liq 21:14:21. Diff the JSON against
   the prototype's `margin-reserve/sim/out/oct10-lanes.json` if present (only the `soterp` -> `talos` key may differ).
   Commit `sim/out/oct10-lanes.json` (~150 KB). Any difference is explained before touching code.
6. **Docs** (~70 lines). `docs/oct10-replay.md` ported from `margin-reserve/docs/oct10-replay.md`: setup, caveats up
   front (in-sample floors, spot as the mark proxy, no funding / fast allowance / keeper downtime), the table from the
   run, the honest reading (rescue alone = parked margin, 84 = 84: the difference is where the money waits; zero needs
   the shrink and costs size), shrink survivors' average size left (SOL 20x ~27%, 10x ~75%) reported separately from
   the featured 20x case (survives at 18%), the two featured timelines, reproduce command. `docs/alarm.md` line 92:
   replace the forward reference with a link to `oct10-replay.md`.
7. **Checks**: `npm run lint`, `typecheck`, `test:unit`, `lint:rust`, `test:program` (untouched, stays green). Stage
   files by name (the `node_modules` symlink is untracked).

Files: `sim/klines.ts` (new, shared kline cache), `sim/oct10-alarm.ts` (imports the loader), `sim/lanes.ts` (new, pure
lane sim), `sim/oct10-lanes.ts` (new, CLI), `sim/out/oct10-lanes.json` (new, chart data), `tests/unit/lanes.test.ts`
(new), `docs/oct10-replay.md` (new), `docs/alarm.md` (link), this PRD. About 340 lines of code and docs in total.
