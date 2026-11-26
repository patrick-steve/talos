# Alarm engine

Code: [`sdk/src/alarm.ts`](../sdk/src/alarm.ts). Tests: [`tests/unit/alarm.test.ts`](../tests/unit/alarm.test.ts).
Replay: [`sim/oct10-alarm.ts`](../sim/oct10-alarm.ts).

## The rule

The keeper sends the backup USDC when the distance from the mark to the liquidation price drops below

```
a = max(floor, Z * sigma * sqrt(tau + 1 s))
```

- `distance = (mark - liqPx) / mark` for a long, `(liqPx - mark) / mark` for a short. Positive means the safe side.
- `sigma` is an EWMA of 1-second log returns. The keeper feeds it raw marks and it resamples them to whole seconds. A
  gap of n seconds decays the estimate n times and spreads that return's variance over the n seconds.
- The owner signs `alarmPriceFromLiq(side, liqPx, a)` on-chain: `liqPx / (1 - a)` for a long, `liqPx / (1 + a)` for a
  short. `rescue` only checks that a fresh Pyth price crossed it.

Prices must be finite and positive, sigma finite and >= 0, and a distance finite and >= 0 (below 1 for a long).
Anything else throws `RangeError`, so a bad input can never turn into an alarm price the owner signs (a long alarm with
`a >= 1` would be negative). In a violent enough storm `a` itself reaches 1; `decide` still returns `rescue: true` and
caps a long's signed alarm distance at 0.99 (an alarm price of 100x the liquidation price). `EwmaVol.update` skips bad
marks and timestamps instead of throwing, because it is fed straight from the venue.

## Constants

| Constant                | Value                        | Why                                                                                                                                                                              |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLOORS`                | BTC 1%, ETH 1.5%, SOL 1.4%   | Worst move during delivery on stressed data (q99.9 plus 25% of the move while the transfer is in flight). Fixed, never lowered when calm                                         |
| `FLOORS_STANDARD_ROUTE` | BTC 1.6%, ETH 2.8%, SOL 2.5% | The same calibration at a 32 s lead time (used with tau = 30 s), for a transfer that may fall back to standard CCTP                                                              |
| `DEFAULT_FLOOR`         | 2%                           | Markets we have not calibrated get a wider floor                                                                                                                                 |
| `Z`                     | 20                           | Chosen in the ruin simulation (`02-ruin-parisian.md`): z = 10 was too tight, up to 6.6 points more liquidated in the crash. Returns are heavy-tailed (one 8 s ETH move of 11.7%) |
| `TAU_FAST_SECS`         | 8.4 s                        | Measured p90 of a fast CCTP transfer from burn to credit (median 7.4 s, max 17.4 s)                                                                                              |
| standard-route tau      | 30 s                         | Standard CCTP waits for finality, about 28 s measured                                                                                                                            |
| `HALF_LIFE_SECS`        | 300 s                        | Chosen in the OR research (`04-synthesis.md` section 4); not separately tuned                                                                                                    |
| warm-up                 | 60 samples                   | `EwmaVol.warm` is false until a minute of returns has been seen                                                                                                                  |
| needed lead             | 10.4 s                       | Fast CCTP p90 8.4 s plus about 2 s to post the Pyth price for `rescue`                                                                                                           |
| maintenance rate (sim)  | BTC 1.25%, ETH 2%, SOL 2.5%  | `1 / (2 * max leverage)`, from the [margining docs](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining)                                                           |

Sources: the OR research synthesis (`ideas/or-research/04-synthesis.md`, section 4, outside this repo) for the rule,
floors and Z; the CCTP latency measurements (`ideas/margin-reserve-validation.md` and `analysis/cctp-latency`, outside
this repo) for 8.4 s and 28 s; [Circle CCTP finality and fees](https://developers.circle.com/cctp/cctp-finality-and-fees)
for what the fast and standard routes are.

## Oct 10, 2025 replay

Binance 1 s spot klines for 18:00-24:00 UTC, the worst crash on record. A position opens every 5 minutes at 10x and 20x,
long and short (288 per coin). The EWMA warms up on the hour before each entry where there is one. Each second the
replay checks liquidation on that second's worst price (low for a long, high for a short), then runs `decide` on the
close, which is all the keeper sees. Lead time is the seconds from the first alarm to liquidation.

| Coin | Positions | Liquidated without help | Min lead | p10 lead | Median lead | Lead < 10.4 s |
| ---- | --------- | ----------------------- | -------- | -------- | ----------- | ------------- |
| SOL  | 288       | 124                     | 33 s     | 164 s    | 819 s       | 0             |
| BTC  | 288       | 84                      | 17 s     | 23 s     | 259 s       | 0             |
| ETH  | 288       | 167                     | 32 s     | 109 s    | 1165 s      | 0             |

All 375 liquidations got at least 17 s of warning; a rescue needs 10.4 s.

```
SOLUSDT, Oct 10 2025 18:00-24:00 UTC: 288 positions, 124 would be liquidated without help
alarm lead time before liquidation: min 33 s, p10 164 s, median 819 s
alarm fired with < 10.4 s to spare (or never): 0 of 124
  10x long : 40 liquidated, 0 with too little warning
  10x short: 5 liquidated, 0 with too little warning
  20x long : 54 liquidated, 0 with too little warning
  20x short: 25 liquidated, 0 with too little warning
BTCUSDT, Oct 10 2025 18:00-24:00 UTC: 288 positions, 84 would be liquidated without help
alarm lead time before liquidation: min 17 s, p10 23 s, median 259 s
alarm fired with < 10.4 s to spare (or never): 0 of 84
  10x long : 40 liquidated, 0 with too little warning
  10x short: 1 liquidated, 0 with too little warning
  20x long : 40 liquidated, 0 with too little warning
  20x short: 3 liquidated, 0 with too little warning
ETHUSDT, Oct 10 2025 18:00-24:00 UTC: 288 positions, 167 would be liquidated without help
alarm lead time before liquidation: min 32 s, p10 109 s, median 1165 s
alarm fired with < 10.4 s to spare (or never): 0 of 167
  10x long : 40 liquidated, 0 with too little warning
  10x short: 35 liquidated, 0 with too little warning
  20x long : 42 liquidated, 0 with too little warning
  20x short: 50 liquidated, 0 with too little warning
```

### Caveats

- **In-sample.** The floors were calibrated on this same day, so the replay shows the rule is consistent with its own
  calibration, not that it generalises. There is one crash sample.
- **Spot, not the perp mark.** Binance spot closes stand in for the venue's mark price.
- **Not modelled:** funding, keeper downtime, Circle fast-transfer allowance limits, partial liquidation, and lead times
  beyond the p90.
- This replay only times the alarm. What the backup money then does is the [lanes replay](oct10-replay.md).

### Reproduce

```bash
npx tsx sim/oct10-alarm.ts SOLUSDT   # also BTCUSDT, ETHUSDT; exits 1 if any liquidation had < 10.4 s warning
```

The first run downloads 22 pages of 1 s klines per coin from Binance `GET /api/v3/klines` into `sim/data/` (ignored by
git); later runs use the cache.
