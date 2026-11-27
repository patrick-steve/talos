# Keeper: watcher, rescue executor and event stream

The keeper is the off-chain half of Talos. The watcher (F-08) reads each protected perps position once per tick, works
out how far it is from liquidation, asks the alarm engine ([alarm.md](alarm.md), `decide()`) whether to send the
backup, and publishes every step as an event. The rescue executor (F-11, `keeper/src/rescue.ts`) plugs in through the
watcher's `onAlarm` hook: it posts a fresh Pyth price and calls `rescue` in the same transaction set, waits for the
CCTP credit on HyperCore, tops up isolated margin with the trader's agent key and, opt-in, shrinks the position.

## The loop

Every `tickMs` (1 s), for each configured position (`keeper/src/watch.ts`, `Watcher.tick`):

1. Read the position (`clearinghouseState`) and the mark (`allMids`) through `keeper/src/hl.ts`.
2. Feed the mark to the EWMA volatility estimate (`EwmaVol`, 1-second returns, 5-minute half-life).
3. No position: emit `position_closed` once if there was one. No liquidation price: skip (clearing an open alarm first). A read still in flight from the previous tick skips this tick.
4. Live mode waits until the estimate has 60 one-second returns (the first mark is not a return, so the first `tick`
   is on read 61). Dry run evaluates from the first read with whatever sigma it has.
5. `decide()` gives the distance, the alarm distance and the alarm price; emit `tick`.
6. Entering the alarm zone emits `alarm`, leaving it emits `alarm_cleared` (edge-triggered, once per crossing).
7. Live mode, inside the alarm zone, hook set and not already running: `await onAlarm(ctx)`. It is called again on
   every crossed tick after the previous call finishes, so retries and cooldown belong to the executor.

A failed read, a rate limit or a bad mark (the F-03 `RangeError`) becomes an `error` event; the next tick runs as usual.

## Events

Served as Server-Sent Events at `http://127.0.0.1:<eventsPort>/events` (bound to loopback only; POST routes take
`application/json` only, so a browser must preflight them); the last 500 non-tick events are replayed to
each new client and listed at `GET /recent`. Non-tick events are also appended to `docs/keeper-events.jsonl` (ignored
by git), one JSON object per line. Every event has `type`, `t` (ms since epoch) and `reserve` (the reserve PDA, base58);
bigints are sent as strings.

| Route                          | Answer                                                                                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /events`                  | SSE of every event; replays the latest `watching` and `backup` of each reserve not already in the history, then the last 500 non-tick events                                |
| `GET /events?reserve=<base58>` | SSE of only that reserve's events, `tick` included; replays its latest `watching` and `backup` (when no longer in its history), then its last 100 non-tick events           |
| `GET /recent`                  | the last 500 non-tick events, JSON array                                                                                                                                    |
| `GET /recent?reserve=<base58>` | that reserve's replay, exactly as `/events?reserve=` sends it, JSON array                                                                                                   |
| `GET /health`                  | `{ ok: true, now, uptimeSecs, tickMs, positions: [{ reserve, coin, hlUser, lastTickMs, lastTickAgeSecs, warm, dryRun, sandbox }] }`; `?reserve=` keeps only those positions |

The `reserve` filter: repeat the parameter for several reserves (`?reserve=A&reserve=B`, at most 20; a comma list is
not accepted). Their histories are merged in emission order, each reserve's sticky events first. Each value must be a
base58 public key (32 bytes); anything else, or an empty value, is a 400 with `{ error }`. A valid reserve the keeper
has never heard from gives an empty replay (`/health`: no position), not an error. Events with an empty `reserve`
(discovery errors, `registered`) appear only on the unfiltered stream.

**History bound.** The unfiltered history is the last 500 events across all reserves. Each reserve also keeps its
own last 100 non-tick events, so a noisy reserve never evicts another's. Every event, `tick` included, marks its reserve as
heard from; once more than 256 reserves have a history, the unwatched one heard from longest ago is dropped. A watched position's history is never dropped (the keeper pins every reserve in
its live map), ticking or not, so reserves made to name the keeper (one `unwatched` each) cannot push it out. The
latest `watching` and `backup` per reserve are kept apart from that bound and dropped only when the keeper stops
watching the position (`events.forget`); only watched positions emit them, so they number at most two per watched
position. Events with an empty `reserve` keep no per-reserve history. Worst case 100 events per reserve for 256 reserves
(more only if more than 256 positions are watched), shared with the global history where they overlap.

The unfiltered replay is the sticky events not already in the last 500 (grouped per reserve, reserves in the order
their first `watching` or `backup` arrived, `watching` before `backup`), then the last 500. Before F-34 the sticky
events came in the order each was first stored, and a stopped position's stayed for good.

**Liveness.** `/health` is for the dashboard's "keeper online": `lastTickMs` is the last tick whose read of the
position and mark succeeded (with or without an open position, and whether or not it emitted a `tick` event), and
`lastTickAgeSecs` is `(now - lastTickMs) / 1000`, both `null` before the first good read. Ticks run every `tickMs`
(1000 ms by default, in the answer); a read slower than a tick skips that tick, and a failed read leaves `lastTickMs`
alone, so the age grows when the keeper is down or the venue unreachable. The threshold is the UI's (for example
online while the age is under 10 s). It tracks one number per watcher and adds nothing to the log or the replay.
Everything in it is already public in the `watching` event; no agent address or key appears.

| Type              | When                                           | Payload                                                             |
| ----------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| `watching`        | keeper start, once per position                | `hlUser`, `coin`, `dryRun`                                          |
| `tick`            | every evaluated read (stream only, not logged) | `mark`, `liqPx`, `distance`, `alarm`, `alarmPrice`, `sigma`, `warm` |
| `alarm`           | distance falls below the alarm distance        | `mark`, `liqPx`, `distance`, `alarm`, `dryRun`                      |
| `alarm_cleared`   | distance back above the alarm, or no liq price | same as `alarm`                                                     |
| `position_closed` | a watched position is gone                     | none                                                                |
| `error`           | read, evaluation or a rescue step failed       | `error` (message, at most 300 characters), `attempt` when retried   |

Rescue events (`keeper/src/rescue.ts`). The four timed ones carry `secondsSinceAlarm = (t - t0) / 1000`:

| Type               | When                                                                                                                                | Payload                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rescue_planned`   | executor dry run only, instead of sending                                                                                           | `amount`, `maxFee`, `fast`, `priceE8`                                                                                                                                     |
| `rescue_sent`      | t1, just before the Pyth post + `rescue` flow                                                                                       | `amount`, `maxFee`, `fast`, `priceE8`, `attempt` (sandbox: `sandbox: true`)                                                                                               |
| `solana_confirmed` | t2, the flow confirmed                                                                                                              | `sig`, `pythTxs` (count), or `landed: "reread"`                                                                                                                           |
| `hl_credited`      | t3, the credit row's own time on HyperCore                                                                                          | `usdc`, `ledgerType`                                                                                                                                                      |
| `margin_added`     | t4, isolated margin added (cross: t4 = t3)                                                                                          | `margin` (`isolated` or `cross`), `usdc`                                                                                                                                  |
| `margin_added`     | sandbox: t4 = t3, nothing added                                                                                                     | `sandbox: true`, `usdc`, `note`                                                                                                                                           |
| `rescue_skipped`   | the Hermes (or MockPrice) price has not crossed the on-chain alarm; sandbox: the MockPrice is older than `maxPriceAgeSecs`          | `priceE8`, `alarmPriceE8`; stale: `stale: true`, `note`                                                                                                                   |
| `rescue_skipped`   | 5% of the amount (the program's fee limit) is under the quote's forward fee; then tries the shrink                                  | `reason: "fee_share"`, `amount`, `shareCap`, `forwardFeeHigh`                                                                                                             |
| `rescue_failed`    | three attempts failed and none landed                                                                                               | `error`, `attempts`                                                                                                                                                       |
| `reserve_empty`    | vault below 1 USDC                                                                                                                  | `vault`                                                                                                                                                                   |
| `refused_cap`      | the per-rescue cap, or the hourly cap left less the fee room, leaves under 1 USDC                                                   | `hourlyLeft`, `maxPerRescue`; `testnetLifetimeLeft` when the testnet lifetime limit is what stopped it                                                                    |
| `backup`           | at start, every 15 s and after an alarm (at most every 5 s), only when it changed; the server always replays the latest per reserve | `vault`, `maxPerRescue`, `maxPerHour`, `hourlyLeft` (the program window; a rescue also keeps room for the fee), `shrinkOptIn`, `paused`; `testnetLifetimeLeft` on testnet |
| `shrunk`           | the opt-in shrink ran                                                                                                               | `fraction` (0.25), `readdedUsdc`; sandbox: `sandbox: true`, `sizeBefore/After`, `liqPx`, `note`; `readdedUsdc` 0                                                          |

`distance` and `alarm` are fractions of the mark (0.014 = 1.4%). The judge sandbox (`keeper/src/sandbox.ts`) adds
`sandbox_price` (`price`, `dryRun`) each time a button sets the price. Sign-up ([below](#sign-up)) adds `registered`
(`hlUser`, `owner`, `agentAddress`, `validUntil`; `reserve` is empty) and `unwatched` (`reason`) when a found reserve is not, or
no longer, watched.

`startEvents(port, logFile, routes, gets)` also takes POST routes (JSON body up to 10 kB) and GET routes (no body). Each
route gets `{ ip, query }`, the caller's address and the URL's search parameters (`reserveFilter(query)` reads and
validates `?reserve=`). A thrown `HttpError` answers with its own status (429 for a rate limit); any
other throw, or bad JSON, answers 400; both with `{ error }`. `OPTIONS` answers 204, and every response carries CORS
for any origin, allowing `GET` and `POST` with a `content-type` header. The keeper registers `/crash`, `/reset` and `/price` (body
`{ price, reserve? }`) for sandbox positions; see [sandbox.md](sandbox.md#keeper-side).

## Config

`keeper/config.json`, or the path in `KEEPER_CONFIG`; see `keeper/config.example.json`. Checked at start; a bad field
stops the keeper with `config: <field> ...`.

| Field                     | Default                               | Meaning                                                                                                                                                       |
| ------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rpc`                     | `SOLANA_RPC_URL`, then public mainnet | Solana RPC for the reserve and the rescue (public devnet if `cluster` is `devnet`)                                                                            |
| `cluster`                 | `mainnet`                             | `mainnet` or `devnet`; sandbox positions need `devnet`                                                                                                        |
| `rescueLog`               | `docs/rescue-log.jsonl`               | rescue latency log; a relative path is from the working directory                                                                                             |
| `testnetHl`               | `false`                               | read the perps testnet; at startup, drop positions whose `hlUser` has no mainnet state ([sandbox.md](sandbox.md#recipient-must-exist-on-hyperliquid-mainnet)) |
| `tickMs`                  | `1000`                                | poll interval, positive integer                                                                                                                               |
| `eventsPort`              | `8787`                                | event server port, positive integer                                                                                                                           |
| `maxDiscovered`           | `50`                                  | sign-up: the most positions discovery watches ([Sign-up](#sign-up))                                                                                           |
| `positions[].owner`       | required                              | reserve owner's Solana pubkey                                                                                                                                 |
| `positions[].hlUser`      | required                              | owner's perps address, `0x` + 40 hex                                                                                                                          |
| `positions[].coin`        | required                              | `SOL`, `BTC` or `ETH`; with `owner` and `hlUser` it picks the reserve (its Pyth feed is a seed)                                                               |
| `positions[].agentKeyEnv` | none                                  | env var with the trader's agent key (never logged)                                                                                                            |
| `positions[].sandbox`     | none                                  | `{ side, liqPx, startPrice, size? }`: a simulated position, devnet and `testnetHl` only ([sandbox.md](sandbox.md#keeper-side))                                |

## Sign-up

With `TALOS_AGENT_STORE_KEY` set (32 bytes as 64 hex; `openssl rand -hex 32`) and the keeper live, a trader signs up
without a config change, and `positions` may be empty. Code: `keeper/src/{agents,signup,discover}.ts`; PRD:
[F-31](prd/F-31-keeper-signup.md).

| Route            | Body                            | Answer                                                                       | Errors                                                                                                           |
| ---------------- | ------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `POST /agent`    | `{ hlUser, owner }`             | `{ agentAddress, agentName, validUntil }`                                    | 400 bad address or owner; 429                                                                                    |
| `POST /register` | `{ hlUser, owner, validUntil }` | `{ ok: true, agentAddress, validUntil }`                                     | 400 bad input, a `validUntil` `/agent` cannot give, agent not approved, approved with no expiry, or expired; 429 |
| `GET /config`    | none                            | `{ keeper, programId, cluster, testnetHl, markets: [{ coin, pythFeedId }] }` | 429                                                                                                              |

1. The app posts `/agent` with the trader's HyperCore address and their Solana wallet (`owner`). The keeper answers
   with an agent for that pair, its expiry `validUntil` (now + 180 days, rounded down to the hour) and the name to
   sign, `Talos valid_until <validUntil>`; Hyperliquid reads the suffix as the expiry. Nothing is stored: the key is
   `HMAC-SHA256(store key, "talos-agent" NUL hlUser NUL owner NUL validUntil)` read as a big-endian integer mod the
   secp256k1 order n (zero refused), so the same inputs in the same hour give the same agent.
2. The trader signs `approveAgent({ agentAddress, agentName })` with their own wallet.
3. The app posts `/register` with the same three values. The keeper derives the agent again and reads `extraAgents`
   for that address on Hyperliquid. It accepts only if that agent is listed with an expiry in the future (an agent
   approved with no expiry is refused), then stores it with the owner and Hyperliquid's expiry. Only the address's own
   key can approve an agent, and this agent exists only for this owner, so the approval is the trader's consent for
   reserves owned by that wallet and no other. A second `/register` for the agent already stored returns at once:
   no Hyperliquid call, no write, no event. One trader has one agent: a new approval (another owner, or a renewal)
   replaces the stored one, as Hyperliquid replaces an agent approved again under the same name.
4. Discovery runs at once after a new approval and every 30 s: `getProgramAccounts` on the program for 264-byte
   accounts whose `params.keeper` (offset 93) is this keeper. A reserve is watched, under the address it was found
   at, when its market is supported (`PYTH_FEEDS`: SOL, BTC, ETH), its address has an unexpired stored agent, and
   **its owner is the owner that agent was approved for**. At most one position per address and market (the reserve
   that sorts first wins), and `maxDiscovered` (config, default 50) in all; reaching the cap gives one `error` event.
   A reserve that fails the testnet recipient check is tried again after 10 minutes. A reserve whose agent expired
   or changed stops being watched, and starts again with the new agent. Each reserve not watched gets one
   `unwatched` event each time its reason changes.
5. Revocation: when an agent call fails with an error that may mean the agent is gone (`isAgentError`, for example
   "User or API Wallet … does not exist"), the keeper reads `extraAgents` again, at most once a minute per trader. If
   our agent is no longer listed, it drops the stored agent and a scan runs at once, which stops the trader's
   positions.

The store is `keeper/agents.enc` (or `TALOS_AGENT_STORE`), AES-256-GCM, mode 0600, ignored by git. A write goes to a
synced temporary file renamed over the store, and memory changes only after it succeeds. A wrong key stops the keeper
at start. Each caller gets 10 sign-up calls and 60 `/config` calls a minute (the caller is the last `X-Forwarded-For`
hop, which Caddy sets), and all callers together get 30 `/register` calls a minute that reach Hyperliquid. A dry run
cannot sign up (it holds no keeper key): setting the store key in a dry run stops the keeper. Security:
[security-model.md](security-model.md#the-agent-store).

## Running dry

```bash
DRY_RUN=1 npm run keeper
```

Reads live data and reports, never calls `onAlarm`. Two read-only info requests per position per tick.

Smoke run, 2026-11-26: `DRY_RUN=1` against public mainnet address `0x5632c831ae74093163f171e122199a244749e78e` (a SOL
short, cross, 20x) for 30 s. 30 `tick` events, 0 `error`; first tick mark 71.19, liquidation 783.24, distance 10.0
(1000%), alarm 1.4% (the SOL floor). Parsing of the live response held.

## Rescue flow

`Rescuer.onAlarm(ctx)` (`keeper/src/rescue.ts`) runs on every crossed tick the watcher reports. t0 is `ctx.t`, the
tick that started this rescue.

1. **One in flight.** A second call while one is running returns at once. Re-read the reserve: paused is an `error`,
   and so is a position on the side the reserve does not protect (nothing is sent, topped up or shrunk); inside the
   on-chain cooldown (`lastRescueTs + cooldownSecs`) it returns, because the last rescue is still landing.
2. **Amount** = min(vault, `maxPerRescue`, hourly cap left in the 3600 s window less a fee room of
   min(`maxFeeCap`, ⌈left × 500 / 10,500⌉), since the window counts `maxFee` too). A vault under 1 USDC emits
   `reserve_empty`, an amount under 1 USDC emits `refused_cap`; both then try the shrink.
3. **Up to 3 attempts**, 1 s apart, each with a fresh Hermes price for the reserve's own `pythFeedId` and a fresh Iris
   quote. If the price has not crossed the on-chain alarm (`alarmCrossed`, the bigint mirror of the program's
   `pyth::alarm_crossed`, tolerance included) it emits `rescue_skipped` and stops, so an uncrossed alarm costs no
   transaction. `maxFee` = min(`maxFeeFor` of the quote ([cctp.md](cctp.md)), `maxFeeCap`, 5% of the amount); when
   that 5% is under the quote's forward fee the rescue is too small to send (a policy choice: it could only run as
   a standard transfer), so it skips with `rescue_skipped` (`fee_share`) and tries the shrink, like `refused_cap`.
   A fee under the unpadded fast fee (`fastFeeFor`) logs `fast: false`, because it runs as a ~28 s standard
   transfer. The flow posts the price with the receiver SDK
   (`closeUpdateAccounts: true`, priority fee 200,000 micro-lamports, each tx sent with `maxRetries: 3`) and runs
   `rescue` in the same set (`keeper/src/pyth.ts`). After a throw, and before giving up on a price that has since
   recovered, it re-reads the reserve: if `lastRescueTs` moved, an earlier send landed and is never resent
   (`solana_confirmed` with `landed: "reread"`).
4. **Credit watch.** Poll `userNonFundingLedgerUpdates` every 500 ms for 120 s for a `send` to the trader, `deposit` or
   `cDeposit` row at or after the first send's t1 - 5 s worth at least `amount` minus the largest `maxFee` sent (any
   attempt may be the one that landed). The trader's own outgoing sends never count.
5. **Top-up.** Cross margin uses the credit as it lands, so there is no agent call. Isolated: the agent calls
   `updateIsolatedMargin` with the credited USDC. Isolated without an agent key is an `error`: the credit sits in the
   free balance.
6. **Shrink** (opt-in, `shrinkOptIn`), only when the reserve cannot pay, an agent key is set and the last shrink was at
   least 60 s ago: a reduce-only IOC for 25% of the size, priced 1% through the mark; for isolated, the freed margin
   (withdrawable after minus before) goes back into the position.

Any `DRY_RUN` other than empty or `0` is a dry run, so a typo cannot run the keeper live. A dry run never reaches the executor (the watcher skips `onAlarm`), loads no keypair, and the live chain adapter
refuses to send. The executor's own dry-run mode stops at `rescue_planned` with no send, agent call or log line.

## Latency log

Every rescue that reached a send appends one JSON line to `rescueLog` (default `docs/rescue-log.jsonl`, ignored by
git); `npm run watch-credit` writes its manual transfers to the same file. How to read it: [rescue-log.md](rescue-log.md).

```json
{
  "reserve": "<reserve PDA>",
  "coin": "SOL",
  "amount": "50000000",
  "maxFee": "246000",
  "fast": true,
  "quote": { "bps": 1, "forwardFeeHigh": "200000" },
  "pythPriceE8": "9900000000",
  "sig": "<rescue tx>",
  "pythTxs": ["<price post tx>", "<rescue tx>"],
  "credited": 49.9,
  "margin": "isolated",
  "t": { "alarm": 0, "rescue_sent": 0, "solana_confirmed": 0, "hl_credited": 0, "margin_added": 0 },
  "secondsSinceAlarm": {
    "alarm": 0,
    "rescue_sent": 0.05,
    "solana_confirmed": 0.45,
    "hl_credited": 3.05,
    "margin_added": 3.6
  }
}
```

`t` values are ms since epoch (zeros above are placeholders). A step not reached is absent, never zero; a failure adds
`error`. A sandbox rescue adds `sandbox: true` (and `margin: "none"`); filter those lines out of latency numbers. Amounts are USDC base units as strings; `credited` is USDC.

## Live wiring

The public sandbox keeper runs on a VM set up by `scripts/deploy-keeper.sh`; see [deploy.md](deploy.md).

`keeper/src/main.ts` builds, per position: a `RescueChain` (the reserve read with `decodeReserve`, the vault balance at
`vaultAta`, and `postWithRescue` with `rescueIx` and a fresh CCTP event keypair), `hermesPrice(HERMES_URL)`,
`quoteMaxFee` from Iris, the `HlReader`, an `Agent` from `process.env[agentKeyEnv]` (a discovered position: from the
agent store), and the log writer. Live mode needs
`KEEPER_KEYPAIR_PATH`, the keypair set as `keeper` in the reserve params; it refuses to start without it. If public
Hermes answers `401 unauthorized` (it did from the build machine on 2026-11-26), set `HERMES_URL` to a keyed endpoint,
or every rescue attempt fails before it sends. A sandbox position ([sandbox.md](sandbox.md)) gets the same executor
with other dependencies: `mockPriceSource` over the reserve's `MockPrice` account instead of Hermes, a `sendRescue` that
passes `mockPricePda` to `rescueIx` in one transaction (400k CU, no Pyth post), the `Sandbox`'s simulated position as the
watcher's `read`, and no `Agent` even when `agentKeyEnv` is set.

## agent-check

```bash
npm run agent-check
```

B-05. Approves a fresh agent named `talos-check` on the perps TESTNET and tries what matters for Talos: isolated
leverage (10x), open an ~$11 SOL long, `updateIsolatedMargin` +1 USDC, a 25% reduce-only trim, close, then `withdraw3`,
`usdSend` and `agentSendAsset` to a stranger (all must be refused) and, with `HL_TESTNET_VAULT` set, a `vaultTransfer`.
It prints Hyperliquid's own liquidation price after the open, the margin and the trim, a table, and flags surprises.
It needs `HL_TESTNET_MAIN_PRIVATE_KEY` (with or without `0x`) with about 3 testnet USDC; on a classic account spot USDC
is moved to perps first, a unified account margins perps from spot directly. Before any client is built it exits 1
without that key or with `HL_NETWORK` set to anything but `testnet`, and its transport is hard-wired to testnet.

### First run (Nov 27, 2026)

Main `0x5d55…21CA` (unified account, 3 testnet USDC), agent `0x05Ff…36e1`, SOL 10x isolated, 0.16 SOL:

| Step                                                 | Hyperliquid's liquidation price | Margin    |
| ---------------------------------------------------- | ------------------------------- | --------- |
| after the open                                       | 66.81                           | 1.12 USDC |
| after the agent adds 1 USDC (`updateIsolatedMargin`) | **60.23**                       | 2.13 USDC |

| Action                                     | Expected | Got     | Venue's words                                                                                                 |
| ------------------------------------------ | -------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| approveAgent (main)                        | allowed  | allowed | ok                                                                                                            |
| agent: updateLeverage SOL isolated 10x     | allowed  | allowed | ok                                                                                                            |
| agent: open ~$11 SOL long                  | allowed  | allowed | filled 0.16                                                                                                   |
| agent: updateIsolatedMargin +1 USDC        | allowed  | allowed | ok                                                                                                            |
| agent: trim 25% (0.04 SOL, reduce-only)    | allowed  | refused | "Order must have minimum value of $10": the size, not a permission (the cut is $2.75)                         |
| agent: withdraw3 1 USDC to a stranger      | refused  | refused | "Must deposit before performing actions. User: <agent>": the venue treats it as the agent's own empty account |
| agent: usdSend 1 USDC to a stranger        | refused  | refused | same as withdraw3                                                                                             |
| agent: agentSendAsset 1 USDC to a stranger | refused  | refused | "Agent can only send asset to same user or their sub-accounts."                                               |
| agent: close the long (reduce-only)        | allowed  | allowed | filled 0.16                                                                                                   |

So an agent key can add isolated margin and Hyperliquid moves the liquidation price at once, and it cannot move
funds out of the account. The trim was refused only for the venue's $10 minimum on an $11 position; a 25% cut needs a
position of $40 or more. The vault transfer was not tried (no `HL_TESTNET_VAULT`).

## Hook

```ts
new Watcher(cfg, { read, emit, dryRun, onAlarm: rescuer.onAlarm });
```

`AlarmContext` (`reserve`, `pos`, `mark`, `decision`, `t`) is exported from `keeper/src/watch.ts`. The watcher calls
the hook again on every crossed tick after the previous call finishes; retries, cooldown and the one-in-flight rule
belong to the executor.
