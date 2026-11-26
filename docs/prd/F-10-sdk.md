# F-10: SDK high-level API: `protect`, `getReserve`, `onRescue`, `withdraw`, `setPaused`

**Task:** B-33 in tasks/01-implementation.md · **Depends on:** F-05 (rescue, `parseRescueSent`), F-03 (alarm math) · **PR:** <#, filled at ship>

## What it is

The five calls a wallet needs to add a "Protect this position" toggle. `protect()` turns a position (coin, side,
liquidation price, deposit) into the instructions that create the trader's reserve with sensible caps and an initial
alarm, or re-aim an existing reserve's alarm, and deposit USDC; the wallet signs them in one transaction.
`getReserve()` reads the reserve and its vault balance, `withdraw()` and `setPaused()` are the owner's controls, and
`onRescue()` notifies the wallet when a rescue fires. Everything only builds instructions or reads state; nothing signs.

## Why the system needs it

`sdk/src/program.ts` has raw instruction builders, but an integrator would have to know eleven `ReserveParams`, the
Pyth feed ids, the alarm floors and the log format to use them. Without this layer the "wallets can add it in ten
lines" claim (B-33, pitch) is not true. Users: wallet integrators, the owner CLI (F-13) and the frontend flow (B-31).

## Scope

**In:**

- `sdk/src/index.ts`, ported from `margin-reserve/sdk/src/index.ts`: re-exports `program`, `cctp`, `alarm`, `sweep`;
  `PYTH_FEEDS` (SOL/BTC/ETH ids, source-linked); `protect`, `getReserve`, `withdraw`, `setPaused`, `onRescue` and
  their types (`ProtectOptions`, `ReserveView`, `RescueNotice`). Wraps `program.ts` builders; duplicates nothing.
- `sdk/package.json`: `@talos/sdk`, `type: module`, `exports: { ".": "./src/index.ts" }`, web3.js/spl-token as peers.
- `tsconfig.json` `paths` entry `"@talos/sdk" -> sdk/src/index.ts` so the README snippet's import resolves in
  typecheck and under tsx (no workspace install, no build step).
- `tests/program/sdk.test.ts`: the prototype's 8 checks (`margin-reserve/tests/sdk.ts`) on the shared harness.
- `docs/sdk.md` (API reference) and a `## For wallets` section in `README.md` with the snippet.

**Out (and where it goes instead):**

- Owner CLI on top of the SDK: F-13. Sample wallet page and "Protect" UI: B-31 (frontend).
- Publishing to npm or a compiled `dist/`: not needed for the hackathon.
- Jupiter Lend allocation in `protect`: B-14, deferred. Sweep helpers already exist in `sweep.ts` (F-06), only re-exported.

## Design

`protect(conn: Pick<Connection,"getAccountInfo">, opts)` returns `{ reserve, vault, alarmPrice, created, instructions }`.
Defaults, unchanged from the prototype so the caps match `docs/security-model.md`:

| Param                | Default                                          | Why                                                   |
| -------------------- | ------------------------------------------------ | ----------------------------------------------------- |
| `alarmPriceE8`       | `alarmPriceFromLiq(side, liqPx, floorFor(coin))` | Floor distance from F-03; the keeper re-aims it after |
| `maxPerRescue`       | the deposit                                      | One lump rescue (research rule: partial top-ups lose) |
| `maxPerHour`         | 2 × per-rescue                                   | Bounds a stolen keeper key to two rescues an hour     |
| `priceToleranceBps`  | 50                                               | Pyth vs venue mark gap                                |
| `maxPriceAgeSecs`    | 60                                               | Fresh price only                                      |
| `cooldownSecs`       | 30                                               | One rescue in flight (fast transfer ~7 s plus credit) |
| `maxFeeCap`          | 0.5 USDC                                         | Worst-case fast-transfer fee per rescue               |
| `keeperAlarmMoveBps` | 1000                                             | Keeper may move the alarm at most 10% per update      |
| `shrinkOptIn`        | false                                            | Shrink is opt-in                                      |

If `getAccountInfo(reserve)` is null: `initReserveIx` + `depositIx`; else owner `updateAlarmIx` + `depositIx`.
Unknown coin or non-positive `liqPx`/deposit throws. `getReserve` decodes with `decodeReserve` and reads the vault's
SPL amount (u64 LE at offset 64, SPL token account layout). `onRescue(conn, cb, { hlUser? })` subscribes with
`onLogs(PROGRAM_ID, …, "confirmed")`, skips failed txs, parses with `parseRescueSent`, filters by lowercase
`hlRecipient`, converts to USDC / price units, and returns `() => conn.removeOnLogsListener(id)`.

Pyth feed ids: https://pyth.network/developers/price-feed-ids (Crypto.SOL/USD, BTC/USD, ETH/USD).

The snippet (README, `docs/sdk.md` and the test) uses free names the integrator supplies: `connection`, `wallet`,
`hlUser`, `keeper`, `notify`. The test defines those over LiteSVM (`wallet.sendTransaction` signs and sends there,
`connection` is a `getAccountInfo`/`onLogs` shim) and contains the snippet verbatim; a check asserts README's block
is a substring of the test file, so the two cannot drift.

Files after this PR: `sdk/src/index.ts`, `sdk/package.json`, `tests/program/sdk.test.ts`, `docs/sdk.md`, edits to
`README.md`, `tsconfig.json`.

## Done when

All in `tests/program/sdk.test.ts` unless noted:

- [ ] The README snippet runs: `protect()` in one signature creates the reserve and deposits 50 USDC (`created` true).
- [ ] The initial alarm is the SOL floor above liquidation: `alarmPrice == 60.8 / (1 − 0.014)`.
- [ ] `getReserve()` shows 50 USDC in the vault, `hlRecipient` equals the HL address, address equals `reserve`.
- [ ] `protect()` again tops up to 60 USDC and re-aims the alarm, `created` false (no re-init).
- [ ] After a real rescue through Circle's mainnet CCTP V2 programs, the snippet's `onRescue` callback fires once with
      amount 50 and price 58.5.
- [ ] The unsubscribe function removes the listener.
- [ ] `setPaused()` pauses; `withdraw()` takes the last 10 USDC back while paused (vault 0).
- [ ] README's `For wallets` code block appears verbatim in the test file.

## Checks that gate the PR

`lint`, `typecheck` (covers the `@talos/sdk` path mapping), `test:unit` (unchanged suites still pass),
`test:program` (needs `anchor build --arch v0` + mainnet fixtures), `lint:rust` (no Rust change; must stay green).

## Risks and open questions

- tsx must honour the tsconfig `paths` mapping; if it does not, the test imports `../../sdk/src/index.js` and the
  substring check compares the snippet minus its import line. Decide at implementation, note it in the PR.
- `export *` of `program.ts` and `cctp.ts` both expose `USDC_MINT_MAINNET`; it is the same binding (cctp re-exports
  program's), so no ambiguity error. Typecheck confirms.
- `onRescue` relies on websocket `onLogs`, which can drop under load; good enough for a toast, not for accounting
  (the keeper's event stream, F-11, is the record). Say so in `docs/sdk.md`.
