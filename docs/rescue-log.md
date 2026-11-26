# Rescue log

How live rescues are recorded, for the latency panel and the pitch. The log itself, `docs/rescue-log.jsonl`, is ignored
by git and **stays empty until the first live rescue**: no rescue has run on mainnet yet. A devnet judge-sandbox rescue
([sandbox.md](sandbox.md)) writes a line with `sandbox: true`; those are not mainnet samples, so the latency panel and
the pitch leave them out (`jq 'select(.sandbox != true)'`).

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
