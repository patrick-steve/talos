# F-10: SDK high-level API: `protect`, `getReserve`, `onRescue`, `withdraw`, `setPaused`

**Task:** B-33 in tasks/01-implementation.md · **Depends on:** F-05 (rescue, `parseRescueSent`), F-03 (alarm math) · **PR:** [#10](https://github.com/patrick-steve/talos/pull/10)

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
Defaults, unchanged from the prototype (also tabled in `docs/sdk.md`):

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

## Plan

Ordered steps (files, purpose, rough size after Prettier):

1. `sdk/src/index.ts` (new, ~150 lines): port of `margin-reserve/sdk/src/index.ts`. Module header with the snippet;
   `export *` of `program`, `cctp`, `alarm`, `sweep`; `PYTH_FEEDS` with the source link; `protect`, `getReserve`,
   `withdraw`, `setPaused`, `onRescue` and `ProtectOptions` / `ReserveView` / `RescueNotice`. Name every default in one
   `DEFAULTS` const (tolerance 50 bps, age 60 s, cooldown 30 s, fee cap 0.5, move 1000 bps) so docs and code read the
   same; name the SPL token-account amount offset (64) with its source link. Only imports builders from `program.ts`,
   `alarm.ts` and `cctp.ts`; adds no encoding. Keep the prototype's `export { PublicKey }`.
2. `sdk/package.json` (new, ~13 lines): `@talos/sdk`, `private`, `type: module`, `exports: { ".": "./src/index.ts" }`,
   `types`, web3.js and spl-token as `peerDependencies`. No scripts, no build.
3. `tsconfig.json` (+3 lines): `"paths": { "@talos/sdk": ["./sdk/src/index.ts"] }`. Check `npm run typecheck` and a
   one-line `tsx -e 'import("@talos/sdk")'` resolve it; if tsx does not, use the PRD fallback (relative import, the
   substring check skips the import line) and say so in the PR.
4. `tests/helpers/pyth.ts` (new, ~45 lines) and `tests/program/rescue.test.ts` (~-40 lines): move `setPrice`,
   `PYTH_RECEIVER`, `PRICE_UPDATE_V2_DISC` and `SOL_FEED` out of `rescue.test.ts` unchanged, so the SDK test writes its
   Pyth price with the same helper instead of a second copy (the prototype inlined the bytes). `rescue.test.ts` only
   changes its imports.
5. `tests/program/sdk.test.ts` (new, ~120 lines): module scope builds the harness (`createSvm()`), funds the trader with
   200 USDC (`setTokenAccount`) and defines the snippet's free names. `connection` is a LiteSVM shim with
   `getAccountInfo`, `onLogs` (stores the handler) and `removeOnLogsListener` (clears it). `wallet` has `publicKey` and
   a `sendTransaction(tx)` that sends `tx.instructions` via `h.send`. `hlUser` is a string, `keeper` a PublicKey, and
   `notify` pushes into an array. Then the README snippet verbatim at top level (top-level await, ESM), then the
   `node:test` cases.
6. `docs/sdk.md` (new, ~90 lines): one section per function (signature, params, return, defaults table with the
   reason for each, copied from this PRD), `PYTH_FEEDS`, the snippet, and the `onRescue` caveat (websocket logs can
   drop; F-11's event stream is the record). Notes that the SDK never signs.
7. `README.md` (+18 lines): `## For wallets` with the snippet (one fenced `ts` block) and a link to `docs/sdk.md`;
   add `docs/sdk.md` to the Docs list.
8. Gates: `anchor build --arch v0` (only if `target/deploy/talos.so` is stale), then `npm run lint`, `typecheck`,
   `test:unit`, `test:program`, `lint:rust`. Run `prettier --write` on README first, then paste the formatted block
   into the test so Prettier keeps both identical. Add the pitch line (snippet length, "one signature to protect") to
   `../tasks/marketing/07-from-the-build.md` with the PR number at ship.

Independent: steps 1-3 together, 4, and 6 can be done in parallel; 5 needs 1-4; 7 needs the final snippet from 5 (and
5's last check needs 7). Total new or changed code about 330 lines (TS ~330, of which product code ~165), docs ~110.

Test cases in `tests/program/sdk.test.ts` (one per Done-when item):

1. `protect: one signature creates the reserve and deposits 50 USDC`: the snippet's send succeeded, `created` true.
2. `protect: initial alarm is the SOL floor above liquidation`: `|alarmPrice - 60.8 / (1 - 0.014)| < 1e-9`.
3. `getReserve: vault 50 USDC, recipient fixed to hlUser, address == reserve`.
4. `protect again: tops up to 60 and re-aims the alarm, created false`: liqPx 58, deposit 10; on-chain
   `alarmPriceE8` equals `round(58 / 0.986 * 1e8)` and vault 60.
5. `onRescue: fires once with amount 50 and price 58.5`: `setPrice` 58.5, real `rescueIx` through Circle's mainnet CCTP
   V2 programs (keeper + fresh event keypair sign, 50 USDC, maxFee 0.3), feed the tx logs to the stored handler;
   `notify` called exactly once with `amountUsdc 50`, `price 58.5`, `hlRecipient == hlUser`.
6. `unsubscribe removes the listener`: `await stop()`, handler cleared.
7. `setPaused pauses; withdraw takes the last 10 back while paused`: paused flag set, vault 0, trader's USDC back.
8. `README For wallets block appears verbatim in this file`: read README, extract the fenced block under
   `## For wallets`, assert it is a substring of `readFileSync(import.meta.url)`.

Guards (in the same file, cheap, no new suite):

- `protect` throws on an unknown coin (`"DOGE"`) and on `liqPx <= 0` / `depositUsdc <= 0`.
- `onRescue` with a different `hlUser` ignores the rescue; a failed tx (`err` set) is skipped.
- `getReserve` returns null for an address that was never protected.
