# F-08: Keeper position watcher and event stream

**Task:** F-08 (B-20, B-27) in `tasks/01-implementation.md` · **Depends on:** F-03 · **PR:** <#, filled at ship>

## What it is

The watching half of the keeper. Every second it reads each configured trader's perps position and the mark price,
keeps a live volatility estimate, works out how far the position is from liquidation, and asks the alarm engine
(`decide()` from F-03) whether it is time to send the backup USDC. Every step is published as a timestamped event to a
local Server-Sent Events stream and a JSONL log, so the app and the judges can watch distance, alarms and (later)
rescues live. It sends nothing; F-11 plugs the rescue in through one `onAlarm` hook.

## Why the system needs it

`rescue` on-chain only fires when someone calls it at the right time. Without a watcher nothing notices danger, and
without the event stream the app has no live distance or latency to show. F-11 (rescue executor) and F-12 (sandbox
endpoints) both build on the `Watcher` and `startEvents` defined here. Users: the keeper operator, the app, judges.

## Scope

**In:**

- `keeper/src/hl.ts`: read side only. `Position` type, `HlReader` with `position(user, coin)` (from
  `clearinghouseState`) and `mark(coin)` (from `allMids`), typed from `@nktkas/hyperliquid` (no `any`).
- `keeper/src/events.ts`: `startEvents(port, logFile, routes)` returning `{ emit, close, port }`: SSE at `/events`
  (replays recent events on connect), `GET /recent`, POST routes with JSON body (10 kB cap, 400 on error), CORS `*` and
  `OPTIONS` preflight (204). JSONL log of every event except `tick`. State lives in the returned handle, not module
  globals (CONTRIBUTING: no global mutable state outside entry points).
- `keeper/src/config.ts`: `loadConfig(path?)` reads `KEEPER_CONFIG` or `keeper/config.json`, validates, returns typed
  `KeeperConfig` / `WatchConfig`. `keeper/config.example.json`.
- `keeper/src/watch.ts`: `Watcher` class, constructor `(cfg, { read, emit, onAlarm?, dryRun })`; `tick(nowMs)`.
- `keeper/src/main.ts`: entry point; loads config, starts events on `eventsPort`, one `Watcher` per position, ticks
  every `tickMs`, catches per position so one bad mark (F-03 `RangeError`) never stops the loop.
- `npm run keeper` (`tsx keeper/src/main.ts`); `DRY_RUN=1` documented.
- Tests `tests/unit/keeper-events.test.ts`, `tests/unit/keeper-watch.test.ts`; `docs/keeper.md`.

**Out (and where it goes instead):**

- Rescue execution, reserve account reads, side check against the reserve, alarm sync (`update_alarm`), Pyth posting,
  CCTP credit watch, t0-t4 log, agent `updateIsolatedMargin` / shrink, `assetIndex`: F-11.
- Sandbox position, mock price, `/crash` `/reset` `/price` routes, `config.sandbox.example.json`: F-12.
- WebSocket subscription instead of 1 s HTTP polling (B-20 mentions it): not needed at 1 s; follow-up if rate-limited.
- `keeper/src/alarm.ts` re-export (F-03 listed it): dropped, the keeper imports `../../sdk/src/alarm.js` directly.

## Design

Logic follows `margin-reserve/keeper/src/main.ts` `Watcher.tick`, minus everything after `decide()`.

| File                         | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keeper/src/hl.ts`           | ~45 lines. `Position { coin, side, size, entryPx, liqPx: number \| null, isolated, leverage, marginUsed, positionValue }`, parsed from `assetPositions[].position` (`szi` sign gives side; `liquidationPx` null when none). Returns `{ pos: null }` for no or zero position. `withdrawable` kept (F-11 needs it). Source: Hyperliquid info endpoint docs (`clearinghouseState`, `allMids`)                                                                                                                                                                                                                            |
| `keeper/src/events.ts`       | ~60 lines. `KeeperEvent { type, t, reserve, ...payload }`; bigint-safe JSON. Types here: `watching`, `tick`, `alarm`, `alarm_cleared`, `position_closed`, `error`; F-11/F-12 extend the union. Ring buffer of 500 non-tick events for replay. `port: 0` allowed (tests)                                                                                                                                                                                                                                                                                                                                               |
| `keeper/src/config.ts`       | ~40 lines. `KeeperConfig { testnetHl, tickMs, eventsPort, positions: WatchConfig[] }`, `WatchConfig { owner, hlUser, coin, agentKeyEnv? }`. Throws naming the field: empty `positions`, `owner` not a public key, `hlUser` not `0x` + 40 hex, empty `coin`, `tickMs`/`eventsPort` not positive integers. Defaults 1000 ms, 8787, mainnet. `rpc` stays optional (F-11 uses it)                                                                                                                                                                                                                                         |
| `keeper/src/watch.ts`        | ~70 lines. `reserve = reservePda(owner, hlUser)` for event ids. `tick`: read position + mark, `EwmaVol.update(mark, now)`; no position: `position_closed` once after one was seen; `liqPx` null: skip. Warm-up as prototype: live mode skips until `vol.warm` (60 samples); dry run evaluates from the first tick. Emits `tick { mark, liqPx, distance, alarm, alarmPrice, sigma, warm }`. `alarm` event once on entering the alarm zone, `alarm_cleared` on leaving; `onAlarm(ctx)` called each crossed tick unless the previous call is still pending (prototype's `busy` guard), so F-11 owns retries and cooldown |
| `keeper/src/main.ts`         | ~30 lines. Log to `docs/keeper-events.jsonl` (already gitignored). No `onAlarm` yet: logs that no executor is wired                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `keeper/config.example.json` | One SOL position with placeholder owner / hlUser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `docs/keeper.md`             | What it does, loop diagram in words, event table (type, when, payload fields), config fields, `DRY_RUN=1 npm run keeper`, the smoke run result                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Changes from the prototype: event `distance` renamed `tick`; `alarm` is edge-triggered (prototype dry run emitted it
every crossed tick); `alarm_cleared` added so the app can drop the banner; events state moved into a handle.

## Done when

- [ ] An SSE client on `/events` receives an emitted event, and a client connecting later gets it replayed
      (`tests/unit/keeper-events.test.ts`).
- [ ] Non-tick events are appended as one JSON line each to the log file; `tick` is not; bigints serialise as strings
      (`tests/unit/keeper-events.test.ts`).
- [ ] A POST route gets the parsed body and returns its JSON; a throwing route returns 400; `OPTIONS` returns 204 with
      `Access-Control-Allow-Origin: *` and allowed methods; unknown path 404 (`tests/unit/keeper-events.test.ts`).
- [ ] With a fake reader, `tick` reports the same distance as `distanceToLiq` for a long and a short
      (`tests/unit/keeper-watch.test.ts`).
- [ ] Price walking into the alarm emits `alarm` once over several crossed ticks, `alarm_cleared` on recovery, and
      `alarm` again on a second crossing; a slow `onAlarm` is not re-entered (`tests/unit/keeper-watch.test.ts`).
- [ ] Live mode emits no `tick` or `alarm` before 60 samples, dry run does; null `liqPx` emits nothing; a closed
      position emits `position_closed` once; a reader error surfaces as `error` and the next tick still runs
      (`tests/unit/keeper-watch.test.ts`).
- [ ] `loadConfig` accepts `keeper/config.example.json` with real-looking values and rejects each bad field with a
      message naming it (`tests/unit/keeper-watch.test.ts`).
- [ ] Optional smoke: `DRY_RUN=1 npm run keeper` against a public mainnet address with an open position prints `tick`
      lines with a finite distance for ~30 s; result reported in the PR and `docs/keeper.md`.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit` (all OS). `test:program` and `lint:rust` must stay green; nothing here touches them.
Feature-specific: the read-only dry-run smoke above (one `clearinghouseState` + one `allMids` per second, well under
the public info rate limit).

## Risks and open questions

- Tests bind real ports: use `port: 0` and close the server in `after`, so parallel test files never collide.
- `@nktkas/hyperliquid` response types may differ from the prototype's `any` access (e.g. `leverage.type`); map them
  in `hl.ts` only, verified by the smoke run.
- Edge-triggered `alarm` changes what the app sees versus the prototype; no app consumes it yet (frontend waits).
- Finding a public address with an open position for the smoke run: pick one from the public leaderboard; skip and
  say so if none parses.
