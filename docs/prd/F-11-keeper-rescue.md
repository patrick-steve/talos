# F-11: Keeper rescue executor, credit watch and agent actions

**Task:** F-11 (B-22, B-23, B-24, B-25, B-05 script) in `tasks/01-implementation.md` · **Depends on:** F-02, F-05,
F-08 · **PR:** <#, filled at ship>

## What it is

The acting half of the keeper. When F-08's `Watcher` says a position is inside its alarm, the executor fetches a fresh
signed Pyth price, posts it and calls `rescue` in the same transaction set, so the program can check that the owner's
alarm price was crossed and send the backup USDC over CCTP V2 fast transfer to the trader's perps balance. It then
waits for the credit on HyperCore, uses the trader's agent key to move it into an isolated position's margin (cross
needs nothing), and, only if the trader opted in and the reserve is spent, shrinks the position by 25%. Each rescue
writes one JSON line with the five timestamps t0 to t4, which feed the latency panel.

## Why the system needs it

Without it Talos only watches: no USDC moves, isolated positions never get the credit, the "reserve empty" story has
no shrink, and there is no measured alarm-to-margin latency. Users: the keeper operator, the trader, judges.

## Scope

**In:**

- `keeper/src/pyth.ts`: Hermes latest update for the reserve's own feed id; post it with
  `@pythnetwork/pyth-solana-receiver` and run our `rescue` instruction in the same flow (prototype `withFreshPrice`).
- `keeper/src/rescue.ts`: `Rescuer` whose `onAlarm(ctx)` is the Watcher hook: amount, maxFee, priority fee, retries,
  one transfer in flight, credit watch, top-up, opt-in shrink, events and the rescue log line.
- `keeper/src/hl.ts`: add `ledger(user, sinceMs)` (`userNonFundingLedgerUpdates`), `assetIndex(coin)` (`meta`) and
  `Agent` with `addIsolatedMargin` (`updateIsolatedMargin`) and `shrink` (reduce-only IOC).
- `keeper/src/events.ts` (new event types), `keeper/src/config.ts` (`rescueLog`), `keeper/src/main.ts` (wiring).
- `keeper/src/agent-check.ts` and `npm run agent-check` (B-05). Hyperliquid testnet only; written, not run here.
- `tests/unit/keeper-rescue.test.ts`; `docs/keeper.md` (rescue flow, latency log); `docs/rescue-log.md`.

**Out (and where it goes instead):**

- Sandbox mock price, simulated position, `/crash` `/reset` `/price`: F-12, through the `PriceSource` and `read` seams.
- Keeper alarm sync (`update_alarm` within `keeper_alarm_move_bps`): follow-up. Until then the executor checks the
  Hermes price against the on-chain alarm before sending, so an uncrossed alarm costs no transaction.
- Running `agent-check` (needs the user's testnet key) and the first live mainnet rescue (needs funded keys): user.
- WebSocket feeds instead of polling; Hermes streaming: not needed at 1 s.

## Design

Logic follows `margin-reserve/keeper/src/main.ts` (`rescue`, `maybeShrink`), `hl.ts`, `pyth.ts`, `agent-check.ts`.

| File                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keeper/src/pyth.ts`        | ~60. `latestUpdate(feedIdHex)` → `{ data: string[], priceE8: bigint, publishTime }` (Hermes `/v2/updates/price/latest`, base64). `postWithRescue({ connection, payer, updateData, feedId, build, programId })` builds with `newTransactionBuilder({ closeUpdateAccounts: true })`, priority `PRIORITY_MICRO_LAMPORTS = 200_000`, sends each tx with `maxRetries: 3`, returns `{ consumerSig, signatures }` (consumer = the tx holding our program id). Feed id comes from `reserve.params.pythFeedId`, not a coin table. Sources: https://docs.pyth.network/price-feeds/use-real-time-data/solana, https://hermes.pyth.network/docs                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `keeper/src/rescue.ts`      | ~150. `Rescuer(cfg, deps)`; deps are interfaces so tests and F-12 inject fakes: `chain { readReserve, vaultBalance, sendRescue(amount, maxFee, update) }`, `price: PriceSource { latest(feedId) }`, `quoteFee(amount)` (F-02 `quoteMaxFee`), `hl { position, ledger }`, `agent?`, `emit`, `appendLog`, `now`, `sleep`, `dryRun`. Flow: t0 = `ctx.t`; re-read reserve; paused → `error`; cooldown active or a rescue in flight → return. `amount = min(vault, maxPerRescue, hourlyLeft)`; below 1 USDC → `reserve_empty` / `refused_cap`, then shrink check. Price check mirrors `pyth::alarm_crossed` (tolerance bps) → else `rescue_skipped`. `maxFee = min(quote.maxFee, maxFeeCap)`, re-quoted on every attempt with a fresh Hermes update; up to 3 attempts, re-reading `lastRescueTs` between them so a landed tx is never resent. Credit: poll `ledger` every 500 ms for 120 s for a row at or after t1 - 5 s with USDC ≥ (amount - maxFee) / 1e6. Top-up: isolated + agent → `addIsolatedMargin(credited)`; cross → nothing; isolated without agent → `error` |
| `keeper/src/hl.ts`          | +~50. `CREDIT_TYPES = ["send", "deposit", "cDeposit"]` as in `scripts/src/watch-credit.ts`. `Agent.shrink`: size × 0.25 at `szDecimals`, limit 1% through the mark, 5 significant figures, IOC, `r: true`. Source: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Shrink rule                 | Only when `params.shrinkOptIn`, an agent key is set, the reserve is spent (no amount ≥ 1 USDC) and the last shrink is ≥ 60 s ago. Isolated: re-add `withdrawable` after minus before. Emits `shrunk { fraction, readdedUsdc }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Events                      | Added: `rescue_sent` (t1), `solana_confirmed` (t2), `hl_credited` (t3), `margin_added` (t4), each with `secondsSinceAlarm`; plus `rescue_planned` (dry run), `rescue_skipped`, `rescue_failed`, `reserve_empty`, `refused_cap`, `shrunk`. t0 is the Watcher's `alarm` time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Rescue log                  | One line per rescue to `cfg.rescueLog` (default `docs/rescue-log.jsonl`, gitignored): `{ reserve, coin, amount, maxFee, quote: { bps, forwardFeeHigh }, pythPriceE8, sig, pythTxs, credited, margin: "isolated" \| "cross" \| "none", t: { alarm, rescue_sent, solana_confirmed, hl_credited, margin_added }, secondsSinceAlarm: {...}, error? }`; missing steps are absent, not zero. Same file as `npm run watch-credit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `keeper/src/main.ts`        | Dry run: no keypair loaded, `Rescuer` with `dryRun` (and the Watcher never calls it). Live: keeper keypair from `KEEPER_KEYPAIR_PATH`, agent key from `process.env[agentKeyEnv]`, never logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `keeper/src/agent-check.ts` | ~75, prototype port, agent name `talos-check`. Transport hard-wired `isTestnet: true`; refuses to start without `HL_TESTNET_MAIN_PRIVATE_KEY` or with `HL_NETWORK` set to anything but `testnet`, before any request. Prints the action table (approveAgent, order, updateIsolatedMargin, withdraw3/usdSend must fail, vaultTransfer if `HL_TESTNET_VAULT`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Done when

- [ ] With fakes for Solana, Hermes, Iris and the venue and a stepped clock, one alarm emits `rescue_sent`,
      `solana_confirmed`, `hl_credited`, `margin_added` in order with rising `t` and
      `secondsSinceAlarm = (tN - t0) / 1000`, and writes exactly one log line holding all five timestamps
      (`tests/unit/keeper-rescue.test.ts`).
- [ ] `amount` is `min(vault, maxPerRescue, hourlyLeft)`; `maxFee` equals `maxFeeFor(amount, bps, forwardFeeHigh)` of
      that attempt's quote, clamped to `maxFeeCap`; a retry uses a new quote and a new price (`keeper-rescue.test.ts`).
- [ ] A second `onAlarm` while one is pending, or during the on-chain cooldown, sends nothing; a send that fails 3
      times emits `rescue_failed`; a failed attempt whose rescue landed is not resent (`keeper-rescue.test.ts`).
- [ ] A Hermes price that has not crossed the on-chain alarm (long and short, at the tolerance edge) sends nothing and
      emits `rescue_skipped` (`keeper-rescue.test.ts`).
- [ ] Credit watch ignores older rows and rows below `amount - maxFee`; on timeout it logs the line without
      `hl_credited` / `margin_added` and with `error` (`keeper-rescue.test.ts`).
- [ ] Isolated calls `addIsolatedMargin(credited)`; cross makes no agent call and still emits `margin_added`
      (`keeper-rescue.test.ts`).
- [ ] Shrink runs only with opt-in, agent and a spent reserve, at most once per 60 s, and re-adds the freed margin only
      when isolated (`keeper-rescue.test.ts`).
- [ ] `dryRun: true` emits `rescue_planned` and calls no send, agent or log write (`keeper-rescue.test.ts`).
- [ ] `agent-check` exits non-zero before any network request without the testnet key and when `HL_NETWORK=mainnet`
      (`keeper-rescue.test.ts`, spawned with a clean env).
- [ ] `loadConfig` accepts `rescueLog` and rejects a non-string (`tests/unit/keeper-watch.test.ts`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`. `test:program` and `lint:rust` must stay green (nothing here touches them).
Feature-specific, optional and read-only: one Hermes latest-price GET and one Iris fee GET for SOL with $10, printed as
the dry-run plan; skipped and said so if Hermes is unreachable from this machine (known).

## Risks and open questions

- The receiver SDK's builder types force an `any` at the consumer-instruction callback; one cast, commented.
- Credit matching could pick up an unrelated deposit in the same window; the amount floor and t1 bound make that
  unlikely, and the log keeps the raw row time so it can be checked.
- `maxFeeCap` below the quote silently turns the rescue into a ~28 s standard transfer; logged as `fast: false`.
- Without alarm sync the on-chain alarm can lag the keeper's alarm, so some keeper alarms end in `rescue_skipped`.
- Open questions 1, 2 and 5 (top-up delay, cut and re-add in one block, agent `vaultTransfer`) stay open until
  `agent-check` and a live rescue are run.
