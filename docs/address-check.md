# "Would Talos have saved you?" address check (simulation)

Code: [`sdk/src/replay.ts`](../sdk/src/replay.ts) (pure engine), [`sdk/src/lanes.ts`](../sdk/src/lanes.ts) (the lane
mechanics it shares with the [Oct 10 replay](oct10-replay.md)), [`app/src/check/`](../app/src/check/) (page, I/O,
copy), served as `app/check.html`. Tests: [`check-replay`](../tests/unit/check-replay.test.ts),
[`check-parse`](../tests/unit/check-parse.test.ts), [`check-state`](../tests/unit/check-state.test.ts). PRD:
[F-23](prd/F-23-address-check.md).

A visitor pastes an address. The browser finds that address's own liquidations, loads the real price path around each,
and replays each one twice: **backup only** and **backup, then cuts**. Read-only; no server and no keys.

## Data sources (checked with read-only calls on 2026-11-27)

| What             | Call                                                                                                                                                                                        | What we get                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fills            | `POST https://api.hyperliquid.xyz/info` `{"type":"userFillsByTime","user","startTime"}` ([info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)) | At most 2,000 fills per response and only the 10,000 most recent; ascending by `time`. A liquidation fill carries `liquidation: {liquidatedUser, markPx, method}`. |
| Maintenance rate | same endpoint, `{"type":"meta"}`                                                                                                                                                            | `universe[].maxLeverage`; maintenance = 1 / (2 x max leverage) ([margining](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining))                    |
| Price path       | `GET https://data-api.binance.vision/api/v3/klines?symbol=<COIN>USDT&interval=1s&startTime&endTime&limit=1000`                                                                              | 1 s spot klines, years back; weight 2 per call. An unknown pair answers 400 `Invalid symbol`.                                                                      |

Both hosts answer with `Access-Control-Allow-Origin: *`, so the browser calls them directly and no proxy is needed.
Hyperliquid's own `candleSnapshot` is 1 minute at best and holds only the 5,000 newest candles (about 3.5 days; a
30-day-old 1m request returned `[]`), so it cannot cover a 90-day window.

## Method

- **Liquidations:** the last **90 days** of fills, paged forward (a page re-asks from its last fill's millisecond and
  drops fills already seen, so a burst split across pages is kept). Keep fills whose `liquidatedUser` is the address (a
  liquidator's fills name someone else), drop spot coins (`@N`, `A/B`). Fills of one coin within 60 s are one
  liquidation; its first fill's `startPosition` gives side and size. The **newest 10** are replayed, the rest counted.
- **Path:** from 2 hours before to 1 hour after the liquidation. A second with no trade carries the last close; a minute
  without one, no Binance pair, or a builder-dex coin (`xyz:`) is **couldn't check**. `kPEPE`-style coins map to the
  pair priced per 1,000. The path is scaled so its close at the liquidation second equals the fill's `markPx`; a
  scale over 2% is **couldn't check**.
- **Implied position:** the history gives size and the liquidation price `Pliq`, not margin. At liquidation equity
  equals maintenance, so at price `P0` the margin is `|q| Pliq mm + q (P0 - Pliq)`. The replay starts an hour before
  the liquidation, or at the position's last open if later, or just after the last close past `Pliq` earlier than the
  final minute (the account must have held more margin then). Margin and leverage there are shown as "about".
- **Replay:** the first hour warms up the volatility estimate; then `runPosition` from `sdk/src/lanes.ts` runs
  `rescueOnly` and `talos` with a reserve of 2x that margin, the keeper's `decide()` alarm, landing 12 s after it net
  of Circle's fees, and the 25% cut at most once a minute. The horizon is 1 hour after the real liquidation.

| Outcome             | When                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Saved by the backup | backup only survives the horizon (the card notes a cut if the cuts lane cut anyway)                                                     |
| Saved by the cuts   | backup only is liquidated, backup + cuts survives; the card shows the size kept                                                         |
| Too fast            | both are liquidated: before the backup landed, or faster than one cut a minute after it                                                 |
| Couldn't check      | no pair, a basis over 2%, a gap in the data, a path short of the horizon (including a liquidation under an hour old), or a failed fetch |

## Limits

- Binance spot stands in for the venue's mark: the scaling removes a constant basis, not a wick only one venue had.
- The implied margin assumes the liquidated size held over the window and no margin was added; cross-margin accounts
  are treated one position at a time; tiered maintenance on large positions is ignored.
- Funding, keeper downtime and partial liquidations are not modelled; real transfer times vary (the 90th percentile of
  our timed fast transfers, [alarm.md](alarm.md)). An alarm on the replay's first second means the position was already
  inside it when the window opens; the card says so instead of quoting the window as lead time. A history at the
  10,000-fill cap is read back only to its oldest fill, and the copy names that date instead of 90 days. A past result says nothing about the next crash.
- A check costs about 110 kline requests at most (10 liquidations x 11 pages), far under Binance's 6,000 weight a
  minute.

## Demo address

`0xf4349a87d8c71a517ecadbefbbc4b0db70fc6108`, public, found in the HLP liquidator vault's public fills. On 2026-11-27
it had 7 liquidations in 90 days (ARB, BTC x2, ENA x2, MET, NEAR); the check replays all 7 as **saved by the backup**
(simulation). A trimmed copy of its fills is the parse test's fixture.
