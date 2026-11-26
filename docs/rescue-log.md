# Rescue log

How live rescues are recorded, for the latency panel and the pitch, and what has run live so far. The log itself,
`docs/rescue-log.jsonl`, is ignored by git; the runs below quote its fields. **No keeper rescue has run on mainnet
yet**, and the three recorded mainnet scenarios (a normal rescue, one refused at the cap, an empty reserve then a
shrink) are still open. A devnet judge-sandbox rescue ([sandbox.md](sandbox.md)) writes a line with `sandbox: true`;
those are not mainnet samples, so the latency panel and the pitch leave them out (`jq 'select(.sandbox != true)'`).

## Live runs

Times are UTC, Nov 26, 2026, from the log lines. Amounts are USDC.

### 1. Mainnet test transfer, 18:31:18

**A hand-built transfer, not a keeper rescue, and n = 1.** `npm run test-transfer -- --send`, approved and signed by
the user: 10 USDC from Solana wallet `762ypyMwFP4hgcQAYaoegovR3nbg3GZeozpMBdxDnJZE` to HyperCore
`0x5d5555C38708D83d873283Dd329b6B1587C021CA`, CCTP V2 fast transfer.

- Solana tx
  [21euaoadesCNG3a6m1Dx2JgMizossJeGpLVatwf9DZpAGyrcgWQJzNiRFEZzcNcij9fJcqshKRW5aDa5dy4weD6p](https://solscan.io/tx/21euaoadesCNG3a6m1Dx2JgMizossJeGpLVatwf9DZpAGyrcgWQJzNiRFEZzcNcij9fJcqshKRW5aDa5dy4weD6p),
  confirmed 0.6 s after the send.
- `maxFee` 0.298523 in the sent transaction (read from its instruction data; the script re-quotes Circle's fee on
  every run, and an earlier dry run had printed 0.303959); Circle took 0.298523 (Iris `feeExecuted`, `forwardState`
  `COMPLETE`).
- 9.701477 credited to the perps balance at 18:31:26.464, **8.464 s after the burn's block time** (ledger row type
  `send`, hash
  [0x4b4d8e76d1d86e544cc70449a83fcc010100a65c6cdb8d26ef1639c990dc483e](https://app.hyperliquid.xyz/explorer/tx/0x4b4d8e76d1d86e544cc70449a83fcc010100a65c6cdb8d26ef1639c990dc483e)),
  measured by `npm run watch-credit`.

### 2. Devnet sandbox, local keeper, 17:18:33

**Not credited on the Hyperliquid testnet.** Reserve `DW2aA3P1Bipdi69SYeiqNKQT6B9pfvKPvJLhXVs7iKsm`, HyperCore
`0x4ea8a1cf2aE79C6bd4D23918c20eeEb4b4d8468F`, 10 USDC, mock SOL price 60.42.

- alarm to `rescue_sent` 1.776 s, to `solana_confirmed` 3.601 s, one attempt; sig
  [WmZbHAQhojSbyU3ueE1qfvkx6teSvujqHoU4Kc1dPEiYjV3CNBk8xkMMK2wDEkZWB9FN3taUQnKFZCDja73k9qm](https://explorer.solana.com/tx/WmZbHAQhojSbyU3ueE1qfvkx6teSvujqHoU4Kc1dPEiYjV3CNBk8xkMMK2wDEkZWB9FN3taUQnKFZCDja73k9qm?cluster=devnet).
- Iris sandbox `complete`, forward tx
  [0x65b9002f533b45140a48459e6760753c58a64486bc5700b6b5b5a28fd10715a0](https://iris-api-sandbox.circle.com/v2/messages/5?transactionHash=WmZbHAQhojSbyU3ueE1qfvkx6teSvujqHoU4Kc1dPEiYjV3CNBk8xkMMK2wDEkZWB9FN3taUQnKFZCDja73k9qm)
  (the link is Circle's record of it).
- The keeper logged `no HyperCore credit within 120 s`. The address had no Hyperliquid mainnet state, and Circle
  documents that a testnet transfer to such an address fails silently
  ([CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)). This is why
  [F-17](prd/F-17-recipient-preflight.md) refuses such a reserve.

### 3. Devnet sandbox, keeper on the cloud server, 18:34:01

**The final testnet credit is open.** Crash pressed on the public URL. Reserve
`bhLySLt78VFCYqcn2hvCrGBhxNVkPCyUJLCgFj1ohaK`, HyperCore `0x5d5555C38708D83d873283Dd329b6B1587C021CA` (by then with
mainnet state from the mainnet transfer), 10 USDC, mock SOL price 60.42.

- alarm to `rescue_sent` 0.504 s, to `solana_confirmed` 1.076 s, one attempt; sig
  [3yRh6z5QncXHZBCbp5vb8JbtvxeFY7X96qNpTcPmbiDAXj6ZNC7QzMTnoKKstZWs7XGgND2unY7FyGW6Kye1BqaT](https://explorer.solana.com/tx/3yRh6z5QncXHZBCbp5vb8JbtvxeFY7X96qNpTcPmbiDAXj6ZNC7QzMTnoKKstZWs7XGgND2unY7FyGW6Kye1BqaT?cluster=devnet),
  program `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY` (the sandbox build).
- Iris sandbox `complete`, forward tx
  [0xb4b77bdfa84370c1e030b615b2694e83eb85cb3b05fb2246b0187f2220cea342](https://iris-api-sandbox.circle.com/v2/messages/5?transactionHash=3yRh6z5QncXHZBCbp5vb8JbtvxeFY7X96qNpTcPmbiDAXj6ZNC7QzMTnoKKstZWs7XGgND2unY7FyGW6Kye1BqaT)
  on HyperEVM testnet: status 1, 9.701729 minted and moved to the CoreDepositWallet
  `0x0b80659a4076e9e93c7dbe0f10675a16a3e5c206`, which emitted a deposit for `0x5d55…21CA` of 970172900 (8-decimal
  units, so 9.701729). These receipt details are from the operator's lookup on the HyperEVM testnet RPC; no public
  testnet explorer link is given.
- The keeper logged `no HyperCore credit within 120 s`, and the Hyperliquid testnet had not credited the balance at the
  time of writing. A possible cause is that the testnet's view of mainnet state lags; that is unconfirmed.

### 4 and 5. Same reserve, after the address was recognised on testnet, 18:50:48 and 19:49:50

Between runs 3 and 4 the Hyperliquid testnet faucet paid the address 1,000 mock USDC (so testnet now knows it:
`userRole` = `user`). Run 4 rescued 9.239741 USDC (alarm to `solana_confirmed` 1.234 s). Before run 5 the owner moved
the testnet balance down to 3 USDC, to rule out Circle's documented $1,000 testnet cap per address
([cctp-on-hypercore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)). Run 5 rescued 10 USDC (alarm to
`rescue_sent` 0.465 s, to `solana_confirmed` 1.124 s; sig
[5Gq33xcp…HboKfR](https://explorer.solana.com/tx/5Gq33xcp8qjgK3xgjLu2fr5uAqrMhBpF2a1L2pfuu28qhRKmwFYkU5ebjaAqvEwwqdKbAZsZHjHZNvpia1HboKfR?cluster=devnet)).
Iris reported both `complete` with `forwardState: COMPLETE` (run 5 forward tx
`0x3424ed8fa6428dd40dfe966c872d02ade02614b68b9922e74b7aaf7cf78f8469`).

**Neither was credited on Hyperliquid testnet.** So for this address, neither "no mainnet state" nor "over the cap by
current balance" explains it. Open possibilities: the $1,000 cap counts everything ever received (the faucet's 1,000
would have used it up), or testnet HyperCore does not credit these deposits at all. Asked in the Hyperliquid and Circle
developer channels. Everything up to the HyperEVM deposit event is confirmed; the mainnet run above confirms the final
hop with real funds.

## Who writes it

- The keeper's rescue executor (`keeper/src/rescue.ts`, wired in `keeper/src/main.ts`): one line for every rescue that
  reached a send, whether it finished or not. Skipped, dry-run, empty and capped alarms write nothing (they are in the
  event log, `docs/keeper-events.jsonl`). The path is `rescueLog` in the keeper config.
- `npm run watch-credit -- <sig>` for a manual `test-transfer`: its own line with the burn time, Iris state and
  credit time.

## What a keeper line holds

One JSON object per line; fields are listed in [keeper.md](keeper.md#latency-log). The ones that matter for latency:

| Key                       | Step                                                                            | Clock     |
| ------------------------- | ------------------------------------------------------------------------------- | --------- |
| `t.alarm` (t0)            | the watcher tick that crossed the alarm and started this rescue                 | keeper    |
| `t.rescue_sent` (t1)      | fresh Pyth price and Iris quote in hand; the transaction set is about to go out | keeper    |
| `t.solana_confirmed` (t2) | the Pyth post and `rescue` transactions confirmed                               | keeper    |
| `t.hl_credited` (t3)      | the credit row on HyperCore (`send`, `deposit` or `cDeposit`)                   | HyperCore |
| `t.margin_added` (t4)     | the agent's `updateIsolatedMargin` returned; cross: the same as t3              | keeper    |

`secondsSinceAlarm` repeats each step as `(tN - t0) / 1000`. A step that was not reached is absent, never zero, and the
line has an `error`: three failed sends (no t2), no credit within 120 s (no t3, t4), or an isolated position without an
agent key (no t4). `fast: false` means `maxFeeCap` was under the Iris quote, so the transfer ran the ~28 s standard
route and its t3 is not a fast-transfer number.

## Reading it

- **t0 to t2** is the keeper and Solana: Hermes, Iris, the Pyth post and the rescue. Retries show up here.
- **t2 to t3** is Circle's fast attestation and the forwarder minting onto HyperCore.
- **t3 to t4** is one agent action; zero for cross.
- t3 comes from HyperCore's clock and the others from the keeper's, so a few hundred ms of skew is possible; the raw
  row time is kept so it can be checked.
- `jq -c 'select(.secondsSinceAlarm) | {coin, fast, s: .secondsSinceAlarm, error}' docs/rescue-log.jsonl` gives one row
  per keeper rescue (it skips the `watch-credit` lines, which have another shape).
