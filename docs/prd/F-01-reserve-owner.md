# F-01: Reserve account and owner instructions

**Task:** F-01 (B-10, B-11, B-13 owner guards) in `tasks/01-implementation.md` · **Depends on:** F-00 · **PR:** [#3](https://github.com/patrick-steve/talos/pull/3)

## What it is

The on-chain home for a trader's backup USDC. A `Reserve` PDA, seeded by the owner and their HyperCore address,
stores the owner's rules (keeper key, market, alarm price, caps) and owns a USDC vault. The owner can create it,
deposit, withdraw at any time (even while paused), change the rules and pause it. The owner or the keeper can move
the alarm price, the keeper only by a bounded step. The SDK gets the matching PDAs, builders and decoder.

## Why the system needs it

`rescue` (F-05) spends from this vault under these rules; without the account there is nothing to protect and no
caps to enforce. The owner instructions carry the "no admin, owner can always exit" promise in the security model.
Users: the trader (owner CLI, web app), the keeper (`update_alarm`, reads `Reserve`), judges reading the guards.

## Scope

**In:**

- `programs/talos/src/state.rs`: `ReserveParams` + `validate`, `Reserve`, `SIDE_LONG`/`SIDE_SHORT`, `AlarmUpdated`.
- `programs/talos/src/errors.rs`: the whole prototype `ReserveError` enum in order, minus `SandboxOnly` (the last
  variant, so every code stays the same). Rescue, Pyth and CCTP variants are unused until F-05.
- `programs/talos/src/constants.rs`: `RESERVE_SEED`, `USDC_MINT` (mainnet / `devnet` feature), parameter bounds,
  `KEEPER_ALARM_UPDATE_INTERVAL_SECS`.
- `lib.rs`: `init_reserve`, `deposit`, `withdraw`, `update_params`, `set_paused`, `update_alarm` and the
  `InitReserve`, `Deposit`, `Withdraw`, `OwnerOnly`, `UpdateAlarm` account structs, as in the prototype.
- `sdk/src/program.ts`: `PROGRAM_ID`, `SIDE_*`, `USDC_MINT_MAINNET`/`USDC_MINT_DEVNET`, `ERR` codes, discriminators,
  `evmBytes`, `feedIdBytes`, `reservePda`, `vaultAta`, the six builders, `decodeReserve`.
- Tests and `docs/program.md` (below).

**Out (and where it goes instead):**

- `rescue`, `RescueSent`, `RESCUE_WINDOW_SECS`, `pyth.rs`, `cctp.rs`, CCTP/Pyth constants, `rescueIx`,
  `parseRescueSent`: F-05 (and F-02 for the SDK's `cctp.ts`).
- `sandbox_set_price`, `MockPrice`, `SandboxOnly`: F-09.
- `set_keeper` / `revoke_keeper` (B-11 wording): not separate instructions. The owner changes or revokes the keeper
  through `update_params` (a new keeper key), as the prototype does; `set_paused` blocks rescues but not keeper
  alarm moves. No follow-up needed.
- `in_flight_until`, `max_lent_bps` and Jupiter Lend (B-10/B-14 wording): the prototype uses `cooldown_secs`
  instead of in-flight tracking, and lending is cut (B-14). Not in the layout.
- `sdk/src/web3.ts`: the prototype's re-export existed for a separate `tests/` package; Talos is one package. Dropped.
- Owner CLI: F-13.

## Design

Ported from `margin-reserve/programs/margin_reserve/src/{state,errors,constants,lib}.rs` and
`margin-reserve/sdk/src/program.ts`; renames only. Instruction names, arg order, account names, seeds and field order
are unchanged, so discriminators (`sha256("global:<ix>")[..8]`, `sha256("account:Reserve")[..8]`) match the prototype.

- Seeds: `Reserve` = `["reserve", owner, hl_recipient (20 bytes)]`; vault = the reserve's USDC ATA (off-curve owner).
- `Reserve` size: 8 discriminator + 240 = **248 bytes**: owner 32, hl_recipient 20, mint 32, bump 1, params 110
  (keeper 32, pyth_feed_id 32, side 1, alarm_price_e8 8, price_tolerance_bps 2, max_price_age_secs 4,
  max_per_rescue 8, max_per_hour 8, cooldown_secs 4, max_fee_cap 8, keeper_alarm_move_bps 2, shrink_opt_in 1),
  paused 1, window_start 8, window_spent 8, last_rescue_ts 8, last_alarm_update_ts 8, rescue_count 4,
  total_rescued 8. Documented in `state.rs` doc comments and `docs/program.md`.
- `validate`: side 0/1, alarm > 0, tolerance ≤ 200 bps, price age 5..=120 s, 0 < max_per_rescue ≤ max_per_hour,
  cooldown ≥ 10 s, fee cap ≤ 2 USDC, keeper move ≤ 2000 bps, keeper ≠ default.
- Guards: `has_one = owner` on deposit / withdraw / update_params / set_paused; mint pinned to `USDC_MINT`; vault
  and owner token account constrained by mint and authority; `ZeroAmount`, `InsufficientReserve` on withdraw;
  `InvalidRecipient` on a zero HyperCore address; keeper alarm moves ≤ `keeper_alarm_move_bps` and ≥ 30 s apart
  (`AlarmMoveTooLarge`), anyone else `NotOwnerOrKeeper`. Withdraw ignores `paused`.
- Error codes (Anchor 6000 + index): `InvalidParams` 6000 … `Overflow` 6019; Anchor `ConstraintHasOne` is 2001.
  Tests assert numeric codes through `expectErrorCode`, using `ERR` from the SDK.

Files after this PR: `programs/talos/src/{lib,state,errors,constants}.rs`, `sdk/src/program.ts`,
`tests/program/owner.test.ts`, `tests/unit/program-sdk.test.ts`, `docs/program.md`.

## Done when

- [x] `init_reserve` stores owner, recipient, mint, keeper and params; vault ATA exists with 0 USDC;
      `decodeReserve` round-trips and the account is 248 bytes. `tests/program/owner.test.ts`
- [x] `init_reserve` rejects a zero recipient (`InvalidRecipient`) and each `validate` bound (`InvalidParams`,
      table-driven, one case per bound). `tests/program/owner.test.ts`
- [x] `deposit` moves USDC into the vault; zero amount → `ZeroAmount`. `tests/program/owner.test.ts`
- [x] `withdraw`: owner withdraws; stranger → `ConstraintHasOne`; zero → `ZeroAmount`; more than the vault →
      `InsufficientReserve`; works while paused. `tests/program/owner.test.ts`
- [x] `update_params` and `set_paused`: owner succeeds; keeper or stranger → `ConstraintHasOne`; invalid params →
      `InvalidParams`. `tests/program/owner.test.ts`
- [x] `update_alarm`: keeper within the step succeeds and emits `AlarmUpdated`; over the step or within 30 s →
      `AlarmMoveTooLarge`; stranger → `NotOwnerOrKeeper`; owner sets any alarm; zero → `InvalidParams`.
      `tests/program/owner.test.ts`
- [x] SDK discriminators equal `sha256("global:<name>")[..8]` / `sha256("account:Reserve")[..8]`, `reservePda`
      matches the seeds, `evmBytes`/`feedIdBytes` reject bad input. `tests/unit/program-sdk.test.ts`
- [x] `docs/program.md` lists accounts, sizes, the six instructions and their guards.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `lint:rust` (fmt + clippy `-D warnings`), and `test:program` after
`anchor build --arch v0` in WSL (harness smoke test plus `owner.test.ts`). Feature-specific: the IDL from
`anchor build` (`target/idl/talos.json`) has the same instruction and account discriminators as the prototype's IDL.

## Risks and open questions

- A renamed or reordered field or instruction silently breaks F-05 and the deployed devnet program: the IDL
  comparison and the unit discriminator test catch it.
- `has_one` failures surface as Anchor code 2001, not a `ReserveError`; tests assert 2001 explicitly.
- `anchor-spl` is already linked by F-00 with `use anchor_spl as _;`; that line goes once the token CPIs use it.
- Keeper moves are bounded relative to the current alarm, so repeated 30 s steps can drift far over time; this is
  the prototype's accepted trade-off (docs/security-model.md: "move the alarm a little at a time"); the owner
  can change the keeper through `update_params`.

## Plan

Line counts are rough, after `prettier` / `cargo fmt` (120 / 100 columns; no `rustfmt.toml`, so `cargo fmt`
rewraps the prototype's long lines; that is expected).

### Steps

1. **Rust program** (one unit, in this order so each file compiles against the last):
   - `programs/talos/src/constants.rs` (~20, new): `RESERVE_SEED`, `USDC_MINT` (mainnet / `devnet` cfg), the six
     parameter bounds, `KEEPER_ALARM_UPDATE_INTERVAL_SECS`, each with a one-line why. No CCTP, Pyth, forwarder or
     `RESCUE_WINDOW_SECS` (F-05).
   - `programs/talos/src/errors.rs` (~45, new): `ReserveError` copied verbatim, `SandboxOnly` dropped (last
     variant, so `InvalidParams` 6000 … `Overflow` 6019 are unchanged).
   - `programs/talos/src/state.rs` (~85, new): `SIDE_*`, `ReserveParams` + `validate`, `Reserve`, `AlarmUpdated`,
     verbatim field order. Adds a size comment on `Reserve` (8 + 240 = 248, params 110) and on `ReserveParams`.
     No `RescueSent`, `MockPrice`, `MOCK_PRICE_SEED`.
   - `programs/talos/src/lib.rs` (~190, rewrite of the skeleton): module doc (owner-side rules only; rescue
     wording arrives with F-05), `pub mod constants/errors/state`, same `declare_id!`, `pub mod talos` with
     `init_reserve`, `deposit`, `withdraw`, `update_params`, `set_paused`, `update_alarm` (bodies verbatim), and
     `InitReserve`, `Deposit`, `Withdraw`, `OwnerOnly`, `UpdateAlarm` (verbatim). Drop `use anchor_spl as _;`
     now that `anchor_spl::token` is used. Arithmetic stays as in the prototype: the keeper-step product is u128
     from u64 × u16 (cannot overflow) and the time difference is i64 seconds, with `overflow-checks = true`.
   - Then `cargo fmt`, `anchor build --arch v0` in WSL, and the IDL check (below).
2. **SDK** (independent of step 1; pure TS):
   - `sdk/src/program.ts` (~190, new): ported from the prototype minus `rescueIx`, `parseRescueSent`, sandbox
     items, the `cctp.js` import and the `SYSVAR_RENT_PUBKEY` re-export. Adds `USDC_MINT_MAINNET` /
     `USDC_MINT_DEVNET` (Circle docs link) and `ERR` (`InvalidParams: 6000` … `Overflow: 6019`). Discriminators
     stay hard-coded bytes from the IDL (unit test proves them). Module header says "talos program client".
   - `tests/helpers/addresses.ts` (~3 changed): re-export `PROGRAM_ID` and build `USDC_MINT` from
     `sdk/src/program.ts`, so the addresses live in one place (program.ts imports no litesvm, so unit tests still
     run on any OS).
   - `tests/unit/program-sdk.test.ts` (~80, new): see Done-when 7.
3. **Program tests** (needs 1 and 2): `tests/program/owner.test.ts` (~250, new). A `setup()` helper gives a fresh
   `createSvm()` with owner, keeper and stranger funded, owner USDC ATA holding 500 USDC (`setTokenAccount`), a
   stranger USDC ATA, `params(over)` (prototype defaults: alarm 70, tolerance 50, age 60, 50/80 USDC caps,
   cooldown 30, fee cap 0.5, keeper move 1000 bps) and, optionally, the reserve already initialised. Fresh SVM per
   `test()` so cases are independent. A small local `alarmEvents(logs)` decodes `Program data:` lines whose first
   8 bytes are `sha256("event:AlarmUpdated")[..8]`. Anchor codes as named local constants: `CONSTRAINT_HAS_ONE`
   2001, `CONSTRAINT_ADDRESS` 2012, `CONSTRAINT_TOKEN_OWNER` 2015 (anchor-lang-error 1.2.2).
4. **Docs** (independent, can run alongside 2 and 3): `docs/program.md` (~70, new): PDAs and seeds, the `Reserve`
   byte table (offsets, 248 bytes), the `validate` bounds, an instruction table (name, signer, args, accounts,
   guards, error), error codes, "withdraw ignores pause; no admin". Link it from `README.md` only if it has a docs
   list (one line).
5. **Gates and close-out**: `npm run lint`, `typecheck`, `test:unit`, `lint:rust`, `test:program` in WSL; tick the
   Done-when boxes; record counts for the PR body. Marketing hand-off line in
   `tasks/marketing/07-from-the-build.md` (owner can always withdraw, even paused, proven in LiteSVM) once the PR
   number exists.

Independent: 1 ∥ 2 ∥ 4. Step 3 needs the built `.so` (1) and the SDK (2). Step 5 last.

### Tests (one block per Done-when item)

1. `init_reserve` stores state: owner, `hlRecipient`, mint, keeper, full params equal what was sent (deep equal
   via `decodeReserve`); `paused` false, counters 0, `lastAlarmUpdateTs` = clock; account data length 248, owner
   = `PROGRAM_ID`; vault ATA exists, owned by the reserve, 0 USDC.
2. `init_reserve` rejects: zero recipient → `ERR.InvalidRecipient`; non-USDC mint → 2012. Table, one row per
   bound → `ERR.InvalidParams`: side 2; alarm 0; tolerance 201; age 4; age 121; `maxPerRescue` 0;
   `maxPerHour` < `maxPerRescue`; cooldown 9; fee cap 2_000_001; keeper move 2001; keeper = default. One
   accepting row at every edge (tolerance 200, age 5 and 120, cooldown 10, fee cap 2 USDC, move 2000,
   `maxPerHour == maxPerRescue`) succeeds.
3. `deposit`: 100 USDC moves owner ATA → vault (both balances checked); zero → `ERR.ZeroAmount`; stranger
   signing for the reserve → 2001.
4. `withdraw`: owner withdraws 10 of 100 (vault 90, owner +10); stranger → 2001; zero → `ERR.ZeroAmount`;
   101 → `ERR.InsufficientReserve`; into a stranger-owned token account → 2015; after `set_paused(true)` the owner
   still withdraws.
5. `update_params` / `set_paused`: owner updates params (decoded params equal the new ones; a changed alarm emits
   `AlarmUpdated { by_keeper: false }`); owner pauses and unpauses (decoded `paused`); keeper and stranger → 2001
   on both; invalid params (e.g. tolerance 201) → `ERR.InvalidParams`.
6. `update_alarm`: keeper waits 30 s after init, moves 70 → 66.5 (5%) and it emits
   `AlarmUpdated { by_keeper: true, old, new }`; exactly 10% (70 → 63) is accepted after another 30 s; 70 → 62.9
   (> 10%) → `ERR.AlarmMoveTooLarge`; a second keeper move 5 s later → `ERR.AlarmMoveTooLarge`; within 30 s of
   init → `ERR.AlarmMoveTooLarge`; stranger → `ERR.NotOwnerOrKeeper`; owner sets 50 immediately (no step, no
   interval); zero from owner or keeper → `ERR.InvalidParams`; the recipient never changes.
7. `tests/unit/program-sdk.test.ts`: each builder's data starts with `sha256("global:<snake_name>")[..8]` and
   carries its args in Borsh order (e.g. `withdrawIx` data = disc + u64 LE; `initReserveIx` data length
   8 + 20 + 110); `decodeReserve` round-trips a hand-built buffer prefixed with `sha256("account:Reserve")[..8]`
   and throws on another prefix; `reservePda` equals `findProgramAddressSync(["reserve", owner, 20 bytes])`;
   `vaultAta` is the off-curve USDC ATA; `evmBytes` rejects short / non-hex / 0x-less-bad input and accepts mixed
   case; `feedIdBytes` rejects 63 chars; `ERR` names and codes match the variant order parsed from
   `programs/talos/src/errors.rs`; SDK `PROGRAM_ID` matches `declare_id!` in `lib.rs`.
8. `docs/program.md` reviewed against the code (no test).

### Feature-specific check

After `anchor build --arch v0`, compare `target/idl/talos.json` with
`../margin-reserve/target/idl/margin_reserve.json`: for the six instructions, their arg names/types and account
names in order, plus the `Reserve` account and `AlarmUpdated` event discriminators, must be identical (a short
`node -e` over both JSON files; output pasted into the PR, not committed).
