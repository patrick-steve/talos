# F-03: Alarm engine and Oct 10 alarm-timing replay

**Task:** F-03 (B-21) in `tasks/01-implementation.md` · **Depends on:** F-00 · **PR:** [#2](https://github.com/patrick-steve/talos/pull/2)

## What it is

The math that decides when a position is close enough to liquidation to send the backup USDC, and the price the owner
signs on-chain as the alarm. Volatility is an EWMA of 1-second log returns with a 5-minute half-life. The alarm fires
when the distance to liquidation drops below `max(floor, 20 * sigma * sqrt(tau + 1 s))`, with tau = 8.4 s (fast CCTP
p90) and fixed floors per market (BTC 1%, ETH 1.5%, SOL 1.4%). A replay of the Oct 10, 2025 crash runs every 1-second
price through this code to show that the alarm gives enough warning.

## Why the system needs it

`rescue` on-chain only checks that a fresh Pyth price crossed the owner's alarm price. Something has to compute that
price and decide when the keeper should act. Without this module the keeper (F-08, F-11), the SDK's `protect` (F-10)
and the lanes replay (F-07) have nothing to call. The replay is the evidence for judges: in the worst crash on record,
375 of 375 liquidations were warned at least 17 s ahead, and a rescue needs 10.4 s.

## Scope

**In:**

- `sdk/src/alarm.ts`, ported from `margin-reserve/sdk/src/alarm.ts` with every export kept: `Side`, `FLOORS`,
  `FLOORS_STANDARD_ROUTE`, `DEFAULT_FLOOR`, `Z`, `TAU_FAST_SECS`, `HALF_LIFE_SECS`, `EwmaVol`, `floorFor`,
  `alarmDistance`, `distanceToLiq`, `alarmPriceFromLiq`, `reserveMultiple`, `Decision`, `decide`.
- One addition: input guards. `alarmDistance`, `distanceToLiq`, `alarmPriceFromLiq` and `decide` throw `RangeError` on
  a non-finite or non-positive price, a negative or non-finite sigma, or a distance outside `[0, 1)`. Today a zero mark
  gives `Infinity` and a long alarm with distance >= 1 gives a negative price, which the owner could sign.
- `tests/unit/alarm.test.ts`: the prototype's 7 tests plus the edge cases below.
- `sim/oct10-alarm.ts`: ported replay, importing `../sdk/src/alarm.js`. Downloads Binance 1 s klines into `sim/data/`
  (ignored); falls back to copying `margin-reserve/sim/data/` by hand if the download is blocked.
- `docs/alarm.md`: the rule, why each constant, the replay table, the in-sample caveat, how to reproduce.

**Out (and where it goes instead):**

- `sim/oct10-lanes.ts` (same-capital outcomes): F-07.
- `keeper/src/alarm.ts` re-export and the live watcher that feeds `EwmaVol`: F-08.
- `sdk/src/index.ts` barrel and `protect()` using `alarmPriceFromLiq`: F-10.
- The keeper's on-chain alarm moves (`update_alarm`, 20% per 30 s): F-01 program, F-11 keeper.
- Recalibrating floors out of sample: not in the hackathon; stated as a caveat in `docs/alarm.md`.

## Design

Logic, constants and names unchanged from the prototype, so F-07's replay and the prototype's numbers still match.

| File                       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sdk/src/alarm.ts`         | ~90 lines. `EwmaVol.update(price, tMs)`: resamples to whole seconds, ignores non-positive prices and same-second marks, decays `lambda^gap` and spreads a gap's squared return over `gap` seconds; `warm` after 60 samples. `decide` uses tau = 30 s and `FLOORS_STANDARD_ROUTE` when `standardRoute` is set (standard CCTP, no fast fee). Constants link to the source: OR research synthesis (Section 4) for the rule, Circle CCTP fast-transfer docs for tau                          |
| `tests/unit/alarm.test.ts` | `node:test` + `assert/strict`, imports `../../sdk/src/alarm.js`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `sim/oct10-alarm.ts`       | Arg `SOLUSDT`, `BTCUSDT` or `ETHUSDT`. 18:00-24:00 UTC, entries every 300 s, 10x/20x, long/short. Liquidation on the intra-second low/high; alarm on closes only. Maintenance rate `1 / (2 * max leverage)` per Hyperliquid margining docs. Exit 1 if any liquidation had < 10.4 s warning. Prototype's `as any[]` replaced by a typed kline tuple `[openMs, o, h, l, c, ...]` (Binance `GET /api/v3/klines` docs). Fails clearly on a non-200 response instead of parsing an error body |
| `docs/alarm.md`            | Rule; constants table (floor per coin, Z = 20, tau 8.4 s, half-life 300 s, 10.4 s needed = 8.4 s CCTP + 2 s Pyth post); replay result table per coin (positions, liquidated, min lead, median lead); caveats: in-sample floors, Binance spot as a stand-in for the perp mark, no funding or keeper downtime                                                                                                                                                                              |

No `npm` script is added; the replay is run with `npx tsx sim/oct10-alarm.ts <SYM>`, documented in `docs/alarm.md`.

## Done when

- [ ] Floor wins with sigma 0; `20 * sigma * sqrt(9.4)` wins in a storm (`tests/unit/alarm.test.ts`).
- [ ] The alarm distance is never below the floor for any sigma >= 0, and `decide` never fires when the distance to
      liquidation is above the floor and sigma is 0 (`tests/unit/alarm.test.ts`).
- [ ] Long alarm price is above liq, short below, and `distanceToLiq(alarmPriceFromLiq(...))` round-trips for both
      sides (`tests/unit/alarm.test.ts`).
- [ ] `decide` fires inside the alarm and not outside, for long and short, fast and standard route (`tests/unit/alarm.test.ts`).
- [ ] EWMA recovers a known sigma within 20%, is not `warm` before 60 samples, treats a 10 s gap as spread out, and
      ignores zero, negative and same-second prices (`tests/unit/alarm.test.ts`).
- [ ] Zero, negative and non-finite mark, liq price or sigma, and a distance >= 1, throw `RangeError`
      (`tests/unit/alarm.test.ts`).
- [ ] Floors are BTC 1%, ETH 1.5%, SOL 1.4%, unknown 2%; `reserveMultiple` matches `k = lev * (q99 + mm) - 1`, never
      negative (`tests/unit/alarm.test.ts`).
- [ ] `npx tsx sim/oct10-alarm.ts` exits 0 for SOLUSDT, BTCUSDT and ETHUSDT, with 124 / 84 / 167 liquidated and min
      lead 33 / 17 / 32 s (375/375 warned >= 17 s); output pasted into `docs/alarm.md` and the PR.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit` (all OS). `test:program` and `lint:rust` must stay green but nothing here touches
them. Feature-specific: the three replay runs above.

## Risks and open questions

- Binance may rate-limit or geo-block the kline download (22 requests per coin). Fallback: copy the prototype's cached
  `sim/data/*.json`; the PR says which source was used.
- The guards change behaviour on bad input from "returns Infinity/NaN" to "throws". Callers (F-08 keeper loop) must
  catch per position so one bad mark doesn't stop the watcher; noted for F-08.
- The 375/375 result is in-sample: the floors were calibrated on this same day. Stated plainly in `docs/alarm.md`.

## Plan

Steps 1, 3 and 4 are independent once step 1's exports exist; step 2 needs step 1; step 5 needs step 3's output.

1. **`sdk/src/alarm.ts`** (new, ~100 lines): port `margin-reserve/sdk/src/alarm.ts` verbatim (same exports, constants
   and EWMA logic), Prettier-formatted (the prototype's one-line `if {...}` bodies expand). Add two private helpers,
   `positive(name, x)` (finite and > 0) and `inUnit(name, d)` (finite and in `[0, 1)`), each throwing `RangeError`.
   Call them from `alarmDistance` (sigma finite and >= 0, floor in `[0, 1)`), `distanceToLiq` (mark, liqPx),
   `alarmPriceFromLiq` (liqPx, distance) and, through those, `decide`. `EwmaVol.update` keeps ignoring bad prices
   (it is fed raw marks; ignoring is the prototype's tested behaviour). Header comment links the OR synthesis rule and
   Circle's fast-transfer docs for tau; `standardRoute` tau 30 s becomes a named `TAU_STANDARD_SECS` constant (not
   exported, so the export list is unchanged).
2. **`tests/unit/alarm.test.ts`** (new, ~110 lines): `node:test` + `assert/strict`, imports `../../sdk/src/alarm.js`.
   One `test` per Done-when item:
   - _floor vs storm_: `alarmDistance(0, 0.01) === 0.01`; storm `0.002` gives `20 * 0.002 * sqrt(9.4)`.
   - _never below floor_: for sigma in `[0, 1e-6, 1e-4, 1e-3, 1e-2]` and each coin floor, `alarmDistance >= floor`;
     `decide` with sigma 0 and mark 0.1% outside the floor is `rescue: false` for long and short.
   - _direction and round-trip_: long alarm price > liq, short < liq; mapping `d` to an alarm price and back with
     `distanceToLiq` returns `d` within 1e-12, both sides, d in `[0, 0.014, 0.5]`.
   - _decide_: the prototype's four SOL cases, plus the same pair on the standard route (floor 2.5%, tau 30 s) and a
     mark past liq (negative distance) firing.
   - _EWMA_: known sigma 0.0005 within 20% after 5000 s; `warm` false after 59 returns, true after 60; 10 s gap gives a
     lower sigma than a 1 s gap; `update` with 0, -1, NaN and a same-second mark leaves sigma and `warm` unchanged.
   - _guards_: `assert.throws(..., RangeError)` for mark / liqPx of 0, -1, NaN, Infinity; sigma -1 and NaN; distance
     1, 1.5 and -0.1 in `alarmPriceFromLiq`; same via `decide`.
   - _floors and sizing_: BTC 0.01, ETH 0.015, SOL 0.014, DOGE 0.02, standard-route values;
     `reserveMultiple(20, 0.05, 0.0125) ≈ 0.25`, `reserveMultiple(2, 0.05, 0.0125) === 0`.
3. **`sim/oct10-alarm.ts`** (new, ~85 lines): port with the import changed to `../sdk/src/alarm.js`. Replace
   `as any[]` with `type Kline = [number, string, string, string, string, ...unknown[]]` (Binance
   `GET /api/v3/klines` docs link), and throw an `Error` naming the HTTP status when `res.ok` is false. Named
   constants for the window, entry step (300 s), warm-up (3600 s) and `NEEDED_SECS = 8.4 + 2`, each with a comment.
   Logic unchanged.
4. **`docs/alarm.md`** (new, ~70 lines): the rule; constants table with the reason and source for each (floors, Z,
   tau fast 8.4 s / standard 30 s, half-life 300 s, warm 60 samples, 10.4 s needed); how the replay works; result
   table filled from step 5; caveats (in-sample floors, Binance spot as stand-in for the perp mark, no funding,
   keeper downtime or partial liquidation); reproduce command.
5. **Run and record**: if `sim/data/` is empty, try the download; on failure copy
   `margin-reserve/sim/data/*.json` into `sim/data/` and note it. Run
   `npx tsx sim/oct10-alarm.ts SOLUSDT|BTCUSDT|ETHUSDT`, expect exit 0, 124 / 84 / 167 liquidated, min lead
   33 / 17 / 32 s. Paste output into `docs/alarm.md`.
6. **Gates**: `npm run lint`, `npm run typecheck`, `npm run test:unit`; `npm run lint:rust` and `test:program` once
   to confirm still green (no build needed unless the program artifact is missing). Stage files by name, never
   `git add -A` (the `node_modules` symlink shows as untracked).
7. **Hand-off**: add the 375/375 line to `tasks/marketing/07-from-the-build.md` at ship.

Files: `sdk/src/alarm.ts`, `tests/unit/alarm.test.ts`, `sim/oct10-alarm.ts`, `docs/alarm.md` (all new); nothing
else changes. Total ~365 lines, about a third of it docs.
