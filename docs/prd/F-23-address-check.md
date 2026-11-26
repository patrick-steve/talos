# F-23: "Would Talos have saved you?" address check

**Task:** B-31 (the check the founder asked for; must explain itself and show both moves) · **Depends on:** F-21 (#22),
F-25 (#23, design system v2) · **PR:** [#25](https://github.com/patrick-steve/talos/pull/25)

## What it is

A visitor pastes a Hyperliquid address. The page finds that address's real liquidations from Hyperliquid's public
history and replays each one twice on the real price path around it: **backup only** (2x the position's margin waits
in a Talos reserve, sent at the keeper's alarm, landing 12 s later) and **backup, then cuts** (the same, plus the opt-in
25% cut at most once a minute once the backup is spent). Each liquidation gets a card: saved by the backup, saved by
the cuts (kept X% of size), too fast, or couldn't check. It is read-only, runs in the browser, and every number says
"simulation".

## Why the system needs it

It is the landing's turn from "Oct 10 happened to someone" to "here is yours" (Scene 7 of
[landing-story.md](../design/landing-story.md)). Without it the pitch shows only our own simulated positions. Users:
traders checking an address, judges, and F-24, which places the section on the served landing.

## Scope

**In:**

- A pure replay engine in `sdk/src/`, importable by the sim and the app: the lane mechanics move out of `sim/lanes.ts`
  unchanged (the sim keeps a thin `runLane` wrapper, and `sim/out/oct10-lanes.json` regenerates byte-identical), plus
  fill parsing, path alignment and outcome classification. The alarm is `decide()` from `sdk/src/alarm.ts`.
- `app/src/check/`: explainer, input, loading steps, summary, result cards with a mini chart, the empty state with the
  Oct 10 sample, errors with retry, methodology footnote and share text, per 09-landing-v2 section 4 and 08 section 3.
- Its own page `app/check.html` (a second Vite input), so this PR does not touch F-22's landing files. F-24 embeds the
  section in the landing.
- `docs/address-check.md`: data sources with evidence, method, assumptions and limits.

**Out (and where it goes instead):**

- Placing the section in the landing scroll, the share image, the "That was Oct 10" heading: F-24 / F-22.
- A server proxy: not needed, both APIs send `Access-Control-Allow-Origin: *` (verified below).
- Margin you'd still have had in dollars: not shown, because margin is implied (below) and a dollar figure would look
  more exact than it is.

## Design

**Data sources** (checked with real read-only calls on 2026-11-27; see `docs/address-check.md`):

- **Liquidations:** `POST https://api.hyperliquid.xyz/info` `{"type":"userFillsByTime","user","startTime"}`
  ([info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)): at most 2,000
  fills per response and only the 10,000 most recent fills, paged forward by `time`. A fill of a liquidation carries
  `liquidation: {liquidatedUser, markPx, method}`; we keep fills where `liquidatedUser` is the address (a liquidator's
  own fills name someone else) and skip spot coins (`@N`). Fills of one coin within 60 s form one liquidation (partial
  liquidations). Recovered: coin, side and size (from `startPosition`), time, and the mark price at liquidation.
  **Not recovered:** leverage, entry or isolated vs cross. **Window: the last 90 days**, newest 10 liquidations.
- **Price path:** HL `candleSnapshot` is 1-minute at best and only the 5,000 most recent candles (about 3.5 days; a
  30-day-old 1m request returned `[]`), too short. So we use **Binance spot 1-second klines** from
  `https://data-api.binance.vision/api/v3/klines` (public market data, CORS `*`, years of history), `<COIN>USDT`, the
  same source and resolution as the Oct 10 replay. The path is scaled so its close at the liquidation second equals HL's
  `markPx` (removes the spot/perp basis); a basis over 2%, or no Binance pair, is **couldn't check**. Builder-dex coins
  (`xyz:`) are couldn't check.
- **Horizon:** 1 h EWMA warm-up, replay from 1 h before the liquidation (or the position's last open, if later) to 1 h
  after it, held at the liquidated size. At most 11 kline requests of 1,000 rows per liquidation.

**Implied position.** With size `q` and the liquidation at mark `Pliq`, equity at price `P` is
`m + q (P - Pliq)` with `m = |q| Pliq mm` (equity equals maintenance at liquidation; `mm = 1 / (2 maxLeverage)` from
`{"type":"meta"}`, [margining](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining)). The **position's
margin** is that equity at the replay start, leverage is notional over it, and both are shown as "about". The backup is
2x that margin, net of the CCTP fast fee and forwarder fee, landing `LAND_SECS` (12 s) after the alarm. This treats a
cross-margin account one position at a time, which the card says.

**Outcomes** (both lanes always run; card rows show both):

| Outcome         | When                                                                                                                                                   | Gauge state (F-25) |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| saved by backup | backup-only survives the horizon (a "cut, not needed" note if the cuts lane cut anyway)                                                                | `saved`            |
| saved by cuts   | backup-only liquidated, cuts lane survives; kept `finalExposure` of size                                                                               | `cut`              |
| too fast        | both liquidated: before the backup landed, or faster than one cut a minute                                                                             | `tooFast`          |
| couldn't check  | no pair, basis over 2%, a gap in the price data, a path short of the horizon (or a liquidation under an hour old), or a fetch that failed for that one | `unknown`          |

**UI state machine** (pure reducer): `idle → invalid | loading(step 1..3, n found) → results | empty | error`; retry
from `error`; `empty` and `error` both show the labelled Oct 10 sample (SOL 10x long, alarm 21:12:29, backup landed
21:12:41, bare position liquidated 21:14:21), read from `sim/out/oct10-lanes.json` `featuredRescue`.

**F-25 contract.** F-25 (#23) merged before coding started, so the check uses it directly: `.field`, `.field-error`
with a `!` glyph, `.sr-status`, `.caveat`, the `--focus` sand ring, `--error`, `.cta`, the chart stroke classes, and
`GaugeState` `saved | cut | tooFast | unknown` with its glyphs. No fallbacks. `PriceChart` is not reused: its price
padding is in dollars (fine for SOL, flat for a $0.20 coin) and it draws lanes, not a size bar, so the card's mini
chart is a small SVG built from `chart.ts` (`scale`, `linePath`, `stepPath`, `priceAt`, `clock`).

**Found while coding.** On the demo's ARB liquidation spot dipped back under the mark for one second just before the
liquidation, so "start after the last earlier crossing of `Pliq`" looks only at closes more than 60 s before it; the
final minute is left to the lane. A line moved by the backup that falls far outside the price range is not drawn (it
would flatten the price); the legend says where it went.

## Done when

- [ ] Lane mechanics live in `sdk/src/lanes.ts`; `tests/unit/lanes.test.ts` passes unchanged and `npx tsx
sim/oct10-lanes.ts` reproduces `sim/out/oct10-lanes.json` byte for byte.
- [ ] Engine on synthetic paths: a wick the backup absorbs is "saved by backup" at full size; a long slide is "saved by
      cuts" with the right kept % and backup-only liquidated; a drop inside 12 s is "too fast"; a NaN gap or a 3% basis
      is "couldn't check"; a cut on a backup-only survivor sets the note (`tests/unit/check-replay.test.ts`).
- [ ] Parsing a recorded real `userFillsByTime` response finds the expected liquidations (coin, side, size, time,
      mark), drops the liquidator-side and spot fills, groups partials, and pages; a recorded kline response parses
      to lo/hi/cl (`tests/unit/check-parse.test.ts`, fixtures in `tests/fixtures/check/`).
- [ ] Reducer: invalid input stays inline with no fetch, steps advance in order, zero liquidations gives `empty`, a
      failure gives `error` and retry returns to `loading`, over 10 found says how many were left out; summary and
      share text say "simulation", have no em dash and never the address (`tests/unit/check-state.test.ts`).
- [ ] Playwright at 1440 and 390 on `check.html`: a real address with liquidations, an empty address, a bad input;
      keyboard only (Tab, Enter), visible sand focus, error text with a glyph, results announced in the live region, no
      horizontal scroll, no console errors. Two screenshots in `docs/design/screenshots/`.
- [ ] Copy fills the 08 `[BUILD:]` facts (window 90 days, Binance spot 1 s scaled to HL mark, 1 h each side); pitch
      facts with caveats in `tasks/marketing/07-from-the-build.md`.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`; `test:program` and `lint:rust` run in `check` but no program
code changes. Feature checks: the byte-identical Oct 10 regeneration and the Playwright run, both noted in the PR.

## Risks and open questions

- Binance spot is a stand-in for HL's mark; the basis scaling fixes a constant offset, not a wick only one venue had.
  Card and footnote say so. Binance's own rate limit (6,000 weight/min) is far above ~110 requests per check.
- Implied margin assumes the size was constant over the window and ignores tiered maintenance on large positions.
- F-25 merged first (#23); the check uses its tokens and components as they are, with no local copies.

## Plan

Ports nothing new from the prototype (`margin-reserve/` has no check); it reuses `sim/lanes.ts` mechanics and
`decide()`. Rough net lines in brackets; about +900 with tests, fixtures excluded.

1. **Move the lane mechanics** (first; everything builds on it). New `sdk/src/lanes.ts` [~95, moved]: constants
   (`RESERVE_X`, `LAND_SECS`, fees, `SHRINK_*`), types, and `runPosition(lane, path, from, to, pos, record)` where
   `pos = { side, coin, mm, P0, q, m, reserve }` and warm-up runs on `path` before `from`. No Node imports, so Vite
   can bundle it. `sim/lanes.ts` [~25] re-exports and keeps `runLane` as the wrapper (`P0 = cl[e]`,
   `m0 = NOTIONAL / lev`, parked lane `m = 3 m0`). Run `lanes.test.ts` and regenerate `oct10-lanes.json`; `git diff` must be
   empty.
2. **Replay engine** `sdk/src/replay.ts` [~150], pure: `liquidationsFromFills(fills, user)` (filter, group within 60 s,
   side and size from `startPosition`, last open time), `binanceSymbol(coin)` (`kPEPE` -> `PEPEUSDT` x1000, `@N` and
   `xyz:` -> null), `pathFromKlines(rows, from, to)` (1 s lo/hi/cl, a missing second carried like `sim/klines.ts`,
   longer gaps -> null), `replayLiquidation(liq, path, mm)` (basis scale, implied margin, `runPosition` for
   `rescueOnly` and `talos`, returns outcome, times, kept %, chart points, `about` flags) and `summarize(results)`.
   Named constants with doc links: `WINDOW_DAYS = 90`, `MAX_LIQUIDATIONS = 10`, `HORIZON_SECS = 3600`,
   `MAX_BASIS = 0.02`, `GROUP_SECS = 60`, `FILLS_PER_PAGE = 2000`, `MAX_FILLS = 10000`.
3. **Fixtures** `tests/fixtures/check/` [json]: a trimmed real `userFillsByTime` response for public address
   `0xf434…6108` (taken from the HLP liquidator's public fills; liquidations on ARB, BTC, ENA, MET, NEAR in Sep-Oct 2026) and a 60-row `BTCUSDT` 1 s kline response around its Oct 8 BTC liquidation. A `meta` excerpt for
   `maxLeverage`.
4. **Engine and parse tests** _(after 2, 3)_: `tests/unit/check-replay.test.ts` [~120], `tests/unit/check-parse.test.ts`
   [~70] (cases in Done when).
5. **App I/O** `app/src/check/api.ts` [~70]: `fetchLiquidations(user)` pages `userFillsByTime` and loads `meta`;
   `fetchPath(symbol, from, to)` pulls klines 1,000 rows at a time, two liquidations in parallel at most; one retry with
   backoff on 429/5xx; `AbortController` so a new check cancels the old one.
6. **State and copy** _(parallel with 5)_: `app/src/check/state.ts` [~70] (reducer, `isAddress`), `app/src/check/copy.ts`
   [~80] (card lines per outcome, summary, share text, methodology, all with "simulation", no em dash, no address,
   window and source facts from the `replay.ts` constants). Test `tests/unit/check-state.test.ts` [~90].
7. **UI** `app/src/check/Check.tsx` [~170]: explainer (4.1), labelled input with inline error (`aria-invalid`,
   `aria-describedby`, `!` + words), loading steps with the shield logo, summary, cards newest first, empty state with
   the sample card, error with retry and sample, "How?" and methodology `<details>`, next steps, share text with copy
   button; a `.sr-status` live region announces each step and the summary. `app/src/check/ResultCard.tsx` [~90]:
   header (`about` leverage), mini SVG chart (price sand, liq line sand dashes, alarm and landed blue, cut ticks blue
   with a stepping size bar, real liquidation red), both rows, outcome word + glyph from `GaugeState`.
   `app/src/check/check.css` [~110], F-25 tokens with F-21 fallbacks. Once F-25 merges, use its `PriceChart` if it
   fits the card without changes; otherwise keep the small local SVG.
8. **Page wiring**: `app/check.html` + `app/src/check/main.tsx` [~15], `app/vite.config.ts` second build input and
   `server.fs.allow` for `../sdk` and `../sim/out` [~6].
9. **Docs**: `docs/address-check.md` [~70] (sources with the verification calls, method, assumptions, limits), link in
   `docs/README.md`, a line in `docs/oct10-replay.md` that the mechanics now live in `sdk/src/lanes.ts`.
10. **Verify**: `npm run check` in WSL; Playwright on `vite preview` at 1440 and 390 with `0xf434…6108`, an address
    with no liquidations, and `0x123`; keyboard only; read the screenshots, fix, commit two to
    `docs/design/screenshots/` (`check-1440.png`, `check-390.png`). Pitch facts to the marketing hand-off.
11. **Rebase** on `main`; if F-25 has merged, drop the fallbacks and switch to its components.

Test cases (one file each): replay: backup absorbs a wick; slide needs cuts (kept 0.75^k); drop inside 12 s; cuts
outrun (both liquidated after landing, "too fast" second variant); NaN gap; basis 3%; short side mirrors long; implied
margin and leverage from `q`, `Pliq`, `mm`. Parse: liquidated-user filter, spot skip, partial grouping, paging stops at
an empty or short page and at 10,000, kline row parse, symbol mapping. State: each transition above, the 10 cap note,
copy rules (simulation present, no em dash, no `0x`).
