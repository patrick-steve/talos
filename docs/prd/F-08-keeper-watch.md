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

## Plan

Steps 1-3 are independent of each other; 4 needs the types from 1 and 3; 5 needs 1-4; tests 6-7 follow their modules;
8 last. About 250 lines of source and 220 of tests in total.

1. `keeper/src/hl.ts` (~45): `Position`, `Snapshot { pos: Position | null; withdrawable: number; mark: number }` and
   `HlReader(testnet)` with `position(user, coin)` and `mark(coin)`, ported from the prototype with the `any` casts
   replaced by the `@nktkas/hyperliquid` response types; `mark` throws if the coin is missing from `allMids`. Drop
   `assetIndex`, `waitForCredit` and `Agent` (F-11).
2. `keeper/src/events.ts` (~60): `startEvents(port, logFile, routes)` returning `{ emit, close, port }` once listening
   (a promise, so `port: 0` reports the real port). Clients, ring buffer and log path live in the closure. Shared
   `toJson` with the bigint replacer; `Route = (body: unknown) => Promise<unknown>`; `EventType` union of `watching`,
   `tick`, `alarm`, `alarm_cleared`, `position_closed`, `error` (F-11/F-12 extend it). Route bodies over 10 kB or bad
   JSON get 400. `close()` ends SSE clients, then the server.
3. `keeper/src/config.ts` (~40) and `keeper/config.example.json` (~10): `loadConfig(path?)` reads
   `path ?? KEEPER_CONFIG ?? keeper/config.json`, applies defaults (`testnetHl` false, `tickMs` 1000, `eventsPort`
   8787), and throws `config: <field> ...` per bad field (`positions[i].owner` checked with `new PublicKey`, `hlUser`
   with `/^0x[0-9a-fA-F]{40}$/`). `rpc` and `agentKeyEnv` optional strings, passed through untouched.
4. `keeper/src/watch.ts` (~70): `Watcher(cfg, { read, emit, onAlarm?, dryRun })` with
   `read: () => Promise<Snapshot>`. Exposes `reserve` (base58 of `reservePda`). Emits `watching` from the constructor.
   `tick(nowMs = Date.now())` wraps everything in try/catch and emits `error` (message, 300 chars), so it never
   rejects. Order: read, `vol.update(mark, nowMs)`, closed-position handling, null `liqPx` skip, warm-up skip (live
   only), `decide()` with `sigma = vol.sigma`, emit `tick`, edge-detect `inAlarm` for `alarm` / `alarm_cleared`, then
   (live only, not busy, `d.rescue`, hook set) `await onAlarm({ reserve, pos, mark, decision, t })` under the `busy`
   flag. Dry run never calls `onAlarm`. `AlarmContext` type exported for F-11.
5. `keeper/src/main.ts` (~30): `dotenv/config`, `loadConfig()`, `DRY_RUN === "1"`, one `HlReader`, `startEvents`
   on `eventsPort` with no routes and `docs/keeper-events.jsonl`, one `Watcher` per position with a reader closure
   over `HlReader`, `setInterval` calling `void w.tick()` for each. Logs `no rescue executor wired (F-11)` once.
   `package.json`: `"keeper": "tsx keeper/src/main.ts"`.
6. `tests/unit/keeper-events.test.ts` (~90), server on port 0 and a temp log dir, closed in `after`:
   - SSE: `fetch` `/events`, emit `alarm`, read the stream until its `data:` line arrives; a second client opened
     afterwards receives it as replay; `GET /recent` returns it.
   - Log: after emitting `tick`, `alarm` (with a bigint field) and `error`, the file has exactly two lines, each valid
     JSON with `t`, and the bigint as a string; `tick` was still delivered on SSE.
   - Routes: POST `/echo` returns the parsed body; a throwing route and invalid JSON return 400 with `{ error }`;
     `OPTIONS` returns 204 with `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Methods` containing `POST`;
     unknown path 404.
7. `tests/unit/keeper-watch.test.ts` (~130), fake reader whose mark and position the test sets, events into an array,
   `nowMs` stepped by 1000:
   - Distance: long (liq 60, mark 75) and short (liq 90, mark 75), dry run; the `tick` distance equals
     `distanceToLiq` and `alarmPrice` equals `decide()`'s.
   - Edge-trigger: SOL long walks from safe into the alarm for 3 ticks, out for 1, in again: `alarm` x2 and
     `alarm_cleared` x1 in that order. Live mode after warm-up with a fake `onAlarm` that resolves on a manual
     signal: two ticks while it is pending call it once; after it resolves the next crossed tick calls it again.
     Dry run with `onAlarm` set: never called.
   - Warm-up: live mode emits no `tick` for the first 60 ticks and does on tick 61 (`EwmaVol` counts returns, so
     the first mark is not a sample); dry run emits `tick` on tick 1.
   - Guards: null `liqPx` emits nothing after `watching`; position present then `pos: null` twice emits
     `position_closed` once; a reader that throws once emits `error` and the following tick emits `tick`; a mark of 0
     (F-03 `RangeError`) emits `error`, not a rejection.
   - Config: `loadConfig` on `keeper/config.example.json` copied to a temp file with a real pubkey and address
     passes with defaults applied; each bad case (empty `positions`, bad `owner`, bad `hlUser`, empty `coin`,
     `tickMs: 0`, `eventsPort: 1.5`) throws a message naming that field.
8. `docs/keeper.md` (~60): job of the keeper, the loop in words, event table (type, when, payload), config fields
   and defaults, how F-11 plugs in via `onAlarm`, `DRY_RUN=1 npm run keeper`, and the smoke run result. Smoke:
   `DRY_RUN=1` with `KEEPER_CONFIG` pointing at a temp config for a public mainnet address with an open position
   (try `0x5632c831ae74093163f171e122199a244749e78e` from the prototype first, else one from the leaderboard), ~30 s,
   read-only; record coin, first `tick` distance and whether parsing held, or that it was skipped.

Checks before the PR: `npm run lint`, `npm run typecheck`, `npm run test:unit`; `test:program` and `lint:rust`
unchanged, run once to confirm green.
