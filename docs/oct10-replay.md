# Oct 10, 2025 lanes replay (simulation)

Code: [`sim/lanes.ts`](../sim/lanes.ts) (one position through one lane, pure; the mechanics live in
[`sdk/src/lanes.ts`](../sdk/src/lanes.ts), shared with the [address check](address-check.md)) and
[`sim/oct10-lanes.ts`](../sim/oct10-lanes.ts) (the replay). Tests: [`tests/unit/lanes.test.ts`](../tests/unit/lanes.test.ts).
Chart data: [`sim/out/oct10-lanes.json`](../sim/out/oct10-lanes.json) (summary, totals and two featured second-by-second
timelines). Whether the alarm fires in time is the [alarm replay](alarm.md#oct-10-2025-replay); this one asks what the
backup money then does.

## Setup

- Binance 1 s spot klines, Oct 10 2025 18:00-24:00 UTC, the same data as the alarm replay (`sim/klines.ts`).
- A $1,000 position opened every 5 minutes, at 10x and 20x, long and short, on SOL, BTC and ETH: 864 positions, each
  held to the end of the data.
- Liquidation is checked on each second's worst price. The keeper only sees closes and decides with the SDK's
  `decide()`, counting USDC already in flight.
- A rescue lands 12 s after the alarm: fast CCTP p90 8.4 s plus about 2 s to post the Pyth price, rounded up, plus
  1 s of slack. It arrives net of Circle's 1 bp fast fee and 0.25 USDC forwarder fee.
- A shrink closes 25% of the current size at the close, with 5 bp slippage and the 4.5 bp taker fee.

Every lane has the **same capital**, 3 times the position's initial margin m0:

| Lane         | Where the money waits                                                                        |
| ------------ | -------------------------------------------------------------------------------------------- |
| `none`       | 1 m0 on the venue, 2 m0 idle in the wallet (never used)                                      |
| `static`     | all 3 m0 parked on the venue from the start                                                  |
| `rescueOnly` | 1 m0 on the venue, 2 m0 in the Talos reserve, all sent at the alarm                          |
| `talos`      | as `rescueOnly`, then an opt-in 25% shrink when the alarm fires again, at most once a minute |

### Caveats

- **In-sample.** The alarm floors were calibrated on this same day. There is one crash sample.
- **Spot, not the perp mark.** Binance spot prices stand in for the venue's mark price.
- **Not modelled:** funding, Circle fast-transfer allowance limits, keeper downtime, and partial liquidation.

## Result

| Lane                                                                      | Liquidated (of 864) |
| ------------------------------------------------------------------------- | ------------------- |
| No backup (1x on the venue, 2x idle in the wallet)                        | 375                 |
| Static: all 3x parked on the venue from the start                         | 84                  |
| Rescue only (1x on the venue, 2x in the Talos reserve, sent at the alarm) | 84                  |
| Rescue + opt-in 25% shrink once the reserve is spent                      | 0                   |

The honest reading:

- **The rescue alone protects exactly as well as parking the money on the venue** (84 = 84). The backup arrived before
  liquidation every time. The difference is where the money waits: in the trader's Solana reserve, withdrawable at any
  time, instead of locked on the venue.
- **Getting to zero needs the shrink, and the shrink costs size.** Among the positions it kept alive, SOL 20x longs had
  27% of their size left on average and SOL 10x longs about 75%.
- 10x positions were mostly fine with any backup; 20x longs on SOL and ETH are where money alone was not enough on this
  day (54% and 47% liquidated in both `static` and `rescueOnly`).

The per-coin rows (with the shrink survivors' average size left) are in `summary` in the JSON and in the script's
output.

## Featured timelines (for the chart)

**SOL 10x long, opened 21:00 UTC: the rescue alone saves it.**

- No backup: liquidated at 21:14:21.
- Talos: alarm at 21:12:29, backup credited at 21:12:41, about 100 s before that liquidation. Survives at full size.

**SOL 20x long, opened 18:00 UTC: the crash case.**

- No backup: liquidated at 19:29:37.
- Static 3x and rescue only: both survive the first leg (rescue sent 19:10:43, landed 19:10:55) and are both liquidated
  at 21:14:17.
- Rescue + shrink: survives the night at 18% of its original size.

## Reproduce

```bash
npx tsx sim/oct10-lanes.ts   # prints the table, writes sim/out/oct10-lanes.json
```

The first run downloads the klines into `sim/data/` (ignored by git), as in the alarm replay; later runs use the cache.
The output is deterministic, so a re-run should leave `sim/out/oct10-lanes.json` unchanged.
