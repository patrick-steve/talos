# F-01: Reserve account and owner instructions

**Task:** F-01 (B-10, B-11, B-13 owner guards) in `tasks/01-implementation.md` · **Depends on:** F-00 · **PR:** <#>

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
  through `update_params` (a new keeper key, or `set_paused`), as the prototype does. No follow-up needed.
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

- [ ] `init_reserve` stores owner, recipient, mint, keeper and params; vault ATA exists with 0 USDC;
      `decodeReserve` round-trips and the account is 248 bytes. `tests/program/owner.test.ts`
- [ ] `init_reserve` rejects a zero recipient (`InvalidRecipient`) and each `validate` bound (`InvalidParams`,
      table-driven, one case per bound). `tests/program/owner.test.ts`
- [ ] `deposit` moves USDC into the vault; zero amount → `ZeroAmount`. `tests/program/owner.test.ts`
- [ ] `withdraw`: owner withdraws; stranger → `ConstraintHasOne`; zero → `ZeroAmount`; more than the vault →
      `InsufficientReserve`; works while paused. `tests/program/owner.test.ts`
- [ ] `update_params` and `set_paused`: owner succeeds; keeper or stranger → `ConstraintHasOne`; invalid params →
      `InvalidParams`. `tests/program/owner.test.ts`
- [ ] `update_alarm`: keeper within the step succeeds and emits `AlarmUpdated`; over the step or within 30 s →
      `AlarmMoveTooLarge`; stranger → `NotOwnerOrKeeper`; owner sets any alarm; zero → `InvalidParams`.
      `tests/program/owner.test.ts`
- [ ] SDK discriminators equal `sha256("global:<name>")[..8]` / `sha256("account:Reserve")[..8]`, `reservePda`
      matches the seeds, `evmBytes`/`feedIdBytes` reject bad input. `tests/unit/program-sdk.test.ts`
- [ ] `docs/program.md` lists accounts, sizes, the six instructions and their guards.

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
  can pause or change the keeper.
