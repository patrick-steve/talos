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

## Plan

Ported from `margin-reserve/keeper/src/{main,pyth,hl,agent-check}.ts`. The decision logic stays free of I/O in
`rescue.ts`; live adapters live only in `main.ts`, `pyth.ts` and `hl.ts`. Target: about 600 added lines including
tests and docs.

### Steps (in order)

1. **`keeper/src/hl.ts`** (+~55). `HlReader.ledger(user, sinceMs)` returns `{ time, type, usdc }[]` from
   `userNonFundingLedgerUpdates` (normalised so fakes stay small); `assetIndex(coin)` (cached `meta`, with
   `szDecimals`); `CREDIT_TYPES`; `Agent(privateKey, reader, testnet)` with `addIsolatedMargin(coin, side, usdc)`
   (ntli = floor(usdc × 1e6), no call if ≤ 0) and `shrink(coin, side, size, fraction, mark)` (reduce-only IOC, 1%
   through the mark as `SHRINK_SLIPPAGE`, 5 significant figures). Sources linked.
2. **`keeper/src/pyth.ts`** (new, ~65). `HERMES_URL`, `PRIORITY_MICRO_LAMPORTS = 200_000`,
   `PriceUpdate { data, priceE8, publishTime }`, the `PriceSource` interface, `hermesPrice(url)` implementing it
   (feed id hex from `reserve.params.pythFeedId`; price scaled to e8 with bigint math from `price` and `expo`), and
   `postWithRescue(...)` (receiver builder with `closeUpdateAccounts: true`, send and confirm each tx with
   `maxRetries: 3`, return `{ consumerSig, signatures }`; one commented `any` at the consumer callback). No coin table.
3. **`keeper/src/events.ts`** (+~12): extend `EventType` with `rescue_planned`, `rescue_sent`, `solana_confirmed`,
   `hl_credited`, `margin_added`, `rescue_skipped`, `rescue_failed`, `reserve_empty`, `refused_cap`, `shrunk`.
   **`keeper/src/config.ts`** (+~4): `rescueLog?: string` through `optString`.
4. **`keeper/src/rescue.ts`** (new, ~170). Exports `alarmCrossed(side, priceE8, alarmE8, tolBps)` (bigint mirror of
   `pyth::alarm_crossed`); `RescueChain { readReserve, vaultBalance(mint), sendRescue({ amount, maxFee, update }) ->
{ sig, pythTxs } }`; `RescuerDeps { chain, price, quoteFee, hl: { position, ledger }, agent?, emit, appendLog,
now, sleep, dryRun }`; `RescueLogLine`; and `Rescuer(cfg: WatchConfig, deps)` with `onAlarm(ctx)`:
   - t0 = `ctx.t`. An `inFlight` flag (set before the first await) makes a second call return at once. Re-read the
     reserve; paused -> `error`; on-chain cooldown (`lastRescueTs + cooldownSecs > now`) -> return.
   - amount = min(vault, maxPerRescue, hourlyLeft) over the 3600 s window. Vault < 1 USDC -> `reserve_empty`;
     amount < 1 USDC -> `refused_cap`; both then go to `maybeShrink`.
   - Attempt loop (`MAX_ATTEMPTS = 3`, 1 s `sleep` between): fresh `price.latest`; not crossed -> `rescue_skipped`
     and stop; fresh `quoteFee(amount)`, maxFee = min(quote.maxFee, maxFeeCap) (`fast: false` when clamped); dry run
     -> `rescue_planned` and stop; t1 -> `rescue_sent`; `sendRescue`; t2 -> `solana_confirmed`. On a throw, re-read
     the reserve: if `lastRescueTs` moved, treat it as landed (`solana_confirmed` with `landed: "reread"`, no sig) and
     never resend; otherwise try again. After 3 failures -> `rescue_failed` and a log line with `error`.
   - Credit: poll `hl.ledger(hlUser, t1 - 5 s)` every 500 ms for 120 s (driven by the injected `now` and `sleep`) for a
     `CREDIT_TYPES` row with time ≥ t1 - 5 s and usdc ≥ (amount - maxFee) / 1e6. t3 = the row's time ->
     `hl_credited`. Timeout -> log line with `error` and no t3 or t4.
   - Top-up: cross -> `margin_added` with t4 = t3, `margin: "cross"`, no agent call; isolated with agent ->
     `addIsolatedMargin(credited)`, t4 = now; isolated without agent -> `error`, `margin: "none"`.
   - Every timed event carries `secondsSinceAlarm = (tN - t0) / 1000`. Exactly one `appendLog(line)` per rescue that
     reached a send (none for skip, plan or empty). `inFlight` is cleared in `finally`.
   - `maybeShrink`: needs `params.shrinkOptIn`, an agent and `now - lastShrink ≥ 60 s`. Reads withdrawable before
     (`hl.position`), calls `agent.shrink(..., 0.25, ctx.mark)`, and when isolated re-adds (after - before) if > 0.
     Emits `shrunk { fraction, readdedUsdc }`.
5. **`keeper/src/main.ts`** (+~45). `Connection(cfg.rpc ?? SOLANA_RPC_URL ?? mainnet)`; the keeper keypair from
   `KEEPER_KEYPAIR_PATH`, loaded only when not a dry run. Per position: a `RescueChain` (`getAccountInfo` +
   `decodeReserve`, `getTokenAccountBalance(vaultAta)`, `sendRescue` = `postWithRescue` with `rescueIx` and a fresh
   event keypair, throwing in dry run), `hermesPrice`, `quoteMaxFee`, an `Agent` from `process.env[agentKeyEnv]`
   (never logged), and `appendLog` = mkdir + `appendFileSync(cfg.rescueLog ?? docs/rescue-log.jsonl)`. Pass
   `onAlarm: r.onAlarm` to the Watcher and drop the "no rescue executor" line.
6. **`keeper/src/agent-check.ts`** (new, ~80) and the `package.json` script `agent-check`. Port with agent name
   `talos-check`. The first statements, before any client is built: exit 1 if `HL_NETWORK` is set to anything but
   `testnet`, or if `HL_TESTNET_MAIN_PRIVATE_KEY` is empty. Transport `isTestnet: true`. Not run here.
7. **`.env.example`** (+~5): `KEEPER_KEYPAIR_PATH`, `HL_AGENT_KEY_1`, `HERMES_URL`, `HL_NETWORK=testnet`,
   `HL_TESTNET_VAULT`, `HL_TEST_COIN`. **`keeper/config.example.json`**: add `rescueLog`.
8. **`tests/unit/keeper-rescue.test.ts`** (new, ~230) and **`tests/unit/keeper-watch.test.ts`** (+~12).
9. **Docs.** `docs/keeper.md` (+~70): rescue flow, new rows in the events table, a `rescueLog` config row, the latency
   log format, live wiring, agent-check, and a rewritten F-11 hook section. `docs/rescue-log.md` (new, ~35): what a
   line holds, who writes it, how to read t0 to t4, and that it stays empty until the first live run.
10. **Checks.** `npm run lint`, `typecheck`, `test:unit`, then `lint:rust` and `test:program` (no rebuild unless the
    build cache is cold). Optional read-only smoke: one Hermes GET (SOL feed) and one Iris GET for 10 USDC through a
    throwaway `tsx -e` that prints the dry-run plan; skipped and noted if Hermes is unreachable.

**Independent:** steps 1, 2, 3, 6 and 7 can be written in parallel. Step 4 needs the types from 1 to 3; 5 needs 1 to 4;
8 needs 3, 4 and 6; 9 comes last.

### Tests (`tests/unit/keeper-rescue.test.ts`)

`rig(opts)` builds a `Rescuer` over fakes: a reserve literal shaped like `decodeReserve` output (long, alarm 100,
50 bps tolerance, maxPerRescue 50 USDC, maxPerHour 100 USDC, cooldown 30 s, maxFeeCap 1 USDC); a vault balance;
`sendRescue` that records calls and can be scripted to throw, or to throw after landing (bumping `lastRescueTs`); a
price fake with a queue of `priceE8`; a quote fake with a queue of `{ bps, forwardFeeHigh }` (maxFee from the real
`maxFeeFor`); a ledger fake keyed on the clock; an agent fake that records calls; captured events and log lines; and a
clock that `sleep` advances.

1. Order and timing: one alarm -> `rescue_sent`, `solana_confirmed`, `hl_credited`, `margin_added` in order, with `t`
   strictly rising and each `secondsSinceAlarm === (t - t0) / 1000`; exactly one log line holding all five `t` keys.
2. Amount and fee: amount is the min of vault, maxPerRescue and hourlyLeft (three cases, one with an active hourly
   window); maxFee equals `maxFeeFor` of that attempt's quote, and is clamped to `maxFeeCap` with `fast: false`; after
   one failed attempt the second send uses the second quote and the second price.
3. One in flight: two concurrent `onAlarm` calls -> one send; during the on-chain cooldown -> no send; three throws ->
   `rescue_failed` and a log line with `error`; a throw whose rescue landed (`lastRescueTs` moved) -> one send only,
   and the flow goes on to the credit watch.
4. Price guard, long and short at the tolerance edge (the Rust test vectors: long 100.50 fires and 100.51 does not;
   short 99.50 fires and 99.49 does not): not crossed -> no send and `rescue_skipped`.
5. Credit watch: an older row and a row below `amount - maxFee` are ignored and the right row wins; no row within
   120 s -> a log line with `error` and without `hl_credited` or `margin_added`.
6. Top-up: isolated -> `addIsolatedMargin(credited)` once; cross -> no agent call and `margin_added` with
   `margin: "cross"`; isolated without an agent -> `error`.
7. Shrink: runs with opt-in, an agent and an empty vault; not without opt-in, not without an agent, not while the
   reserve can still pay; a second alarm within 60 s does not shrink again, one at 60 s does; isolated re-adds
   (after - before), cross does not.
8. Dry run: `rescue_planned` with amount and maxFee; zero `sendRescue`, agent and `appendLog` calls.
9. agent-check guard: spawn `node --import <resolved tsx> keeper/src/agent-check.ts` with an env of only `PATH`, `cwd`
   set to a temp dir and `DOTENV_CONFIG_PATH` pointing at a missing file, so a real `.env` is never loaded. It exits
   non-zero with the key message; with a dummy key and `HL_NETWORK=mainnet` it exits non-zero with the network
   message. Both finish before any request.
10. Guards: `alarmCrossed` unit vectors; a paused reserve -> `error` and no send.

`tests/unit/keeper-watch.test.ts`: `loadConfig` accepts `rescueLog: "x.jsonl"` and rejects `rescueLog: 5`.
