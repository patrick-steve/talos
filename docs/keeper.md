# Keeper: watcher and event stream

The keeper is the off-chain half of Talos. This part (F-08) only watches: it reads each protected perps position once
per tick, works out how far it is from liquidation, asks the alarm engine ([alarm.md](alarm.md), `decide()`) whether to
send the backup, and publishes every step as an event. It never signs or sends anything. The rescue itself (Pyth post,
`rescue` instruction, CCTP credit, agent top-up or shrink) is F-11 and plugs in through one hook.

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

| Type              | When                                           | Payload                                                             |
| ----------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| `watching`        | keeper start, once per position                | `hlUser`, `coin`, `dryRun`                                          |
| `tick`            | every evaluated read (stream only, not logged) | `mark`, `liqPx`, `distance`, `alarm`, `alarmPrice`, `sigma`, `warm` |
| `alarm`           | distance falls below the alarm distance        | `mark`, `liqPx`, `distance`, `alarm`, `dryRun`                      |
| `alarm_cleared`   | distance back above the alarm, or no liq price | same as `alarm`                                                     |
| `position_closed` | a watched position is gone                     | none                                                                |
| `error`           | read or evaluation failed                      | `error` (message, at most 300 characters)                           |

`distance` and `alarm` are fractions of the mark (0.014 = 1.4%). F-11 and F-12 add their own types.

`startEvents(port, logFile, routes)` also takes POST routes (JSON body up to 10 kB; a throw or bad JSON returns 400 with
`{ error }`), answers `OPTIONS` with 204 and CORS for any origin. The watcher passes none; F-12's sandbox uses them.

## Config

`keeper/config.json`, or the path in `KEEPER_CONFIG`; see `keeper/config.example.json`. Checked at start; a bad field
stops the keeper with `config: <field> ...`.

| Field                     | Default  | Meaning                                   |
| ------------------------- | -------- | ----------------------------------------- |
| `rpc`                     | none     | Solana RPC (used by F-11)                 |
| `testnetHl`               | `false`  | read the perps testnet instead of mainnet |
| `tickMs`                  | `1000`   | poll interval, positive integer           |
| `eventsPort`              | `8787`   | event server port, positive integer       |
| `positions[].owner`       | required | reserve owner's Solana pubkey             |
| `positions[].hlUser`      | required | owner's perps address, `0x` + 40 hex      |
| `positions[].coin`        | required | market, e.g. `SOL`                        |
| `positions[].agentKeyEnv` | none     | env var with the agent key (used by F-11) |

## Running dry

```bash
DRY_RUN=1 npm run keeper
```

Reads live data and reports, never calls `onAlarm`. Two read-only info requests per position per tick.

Smoke run, 2026-11-26: `DRY_RUN=1` against public mainnet address `0x5632c831ae74093163f171e122199a244749e78e` (a SOL
short, cross, 20x) for 30 s. 30 `tick` events, 0 `error`; first tick mark 71.19, liquidation 783.24, distance 10.0
(1000%), alarm 1.4% (the SOL floor). Parsing of the live response held.

## F-11 hook

```ts
new Watcher(cfg, { read, emit, dryRun, onAlarm: async ({ reserve, pos, mark, decision, t }) => { ... } });
```

`AlarmContext` is exported from `keeper/src/watch.ts`. `main.ts` currently wires no hook and says so at start.
