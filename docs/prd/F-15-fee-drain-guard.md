# F-15: Fee-drain guard

**Task:** B-12 follow-up (found by the F-14 review) · **Depends on:** F-14 · **PR:** <#, filled at ship>

## What it is

`rescue` caps Circle's `max_fee` at a share of the amount being sent (5%, `MAX_FEE_BPS_OF_AMOUNT = 500`) and
counts `amount + max_fee` against the owner's `max_per_hour`. The keeper never asks for a fee the program would
refuse: it clamps to the new limit, or skips with a clear event when the limit is under Circle's forward fee.

## Why the system needs it

A stolen keeper key can't redirect the principal (it only goes to the owner's own HyperCore address), but today it
can waste the reserve on fees: `rescue` only checks `max_fee <= max_fee_cap` and `max_fee < amount`, and the hour
window counts `amount` only. Rescues of `max_fee_cap` plus one base unit, one per cooldown, burn up to 720 USDC an
hour at the parameter bounds (docs/security-model.md "Limits"). After this PR the fee is at most 5% of what is
moved, and moved plus fees stays inside `max_per_hour`: at most 500 / 10 500 ≈ 4.8% of `max_per_hour` per window.
Trader and judge get one precise number instead of an open follow-up.

## Scope

**In:**

- `programs/talos/src/constants.rs`: `MAX_FEE_BPS_OF_AMOUNT: u64 = 500` with its rationale.
- `programs/talos/src/lib.rs` `rescue`: `max_fee * 10_000 <= amount * MAX_FEE_BPS_OF_AMOUNT` in u128 (new error),
  and `window_spent += amount + max_fee` (checked). The existing `FeeTooHigh` check stays as is.
- `programs/talos/src/errors.rs`: `FeeOverAmountShare` appended after `SandboxOnly` (6021); `sdk/src/program.ts` `ERR`.
- `programs/talos/src/state.rs`: the `max_per_hour` comment says "fixed one-hour window (`RESCUE_WINDOW_SECS`)",
  not "rolling", and that it counts amount plus `max_fee`.
- `keeper/src/rescue.ts`: size `amount` so `amount + fee ceiling <= hourlyLeft`; clamp `maxFee` to
  `min(quote.maxFee, maxFeeCap, amount × 500 / 10 000)`; skip with `rescue_skipped { reason: "fee_share" }` when
  that limit is below `quote.forwardFeeHigh` (a burn that can't pay the forward would not reach HyperCore).
- Tests (below), docs/security-model.md, docs/program.md, docs/keeper.md event table, marketing row.

**Out (and where it goes instead):**

- A program-side minimum rescue amount: the share rule already makes tiny rescues pointless; not needed.
- Alarm drift across steps: F-16, built in parallel.
- Changing `MAX_FEE_CAP`, the cooldown or the fixed window boundary (2 × `max_per_hour` across a boundary stays a
  documented limit).

## Design

**Why 500 bps.** docs/cctp.md: Circle's fast fee on 2026-11-26 was 1 bp plus a 0.247972 USDC forward fee; the keeper
asks `maxFee = ceil((ceil(amount × bps / 10 000) + forwardFee.high) × 1.2)`, about 0.298 USDC + 1.2 bp. That is under
5% from about 6 USDC up (at 10 USDC: 0.299 vs a 0.5 limit; at 50: 0.304 vs 2.5). The real fee is far below 5% for
any sensible rescue, so honest rescues of 6 USDC or more stay fast; smaller ones clamp to a standard transfer or
skip. The B-15 demo rescue must therefore be at least ~6 USDC (say 10), not 2-5: noted in the task list.

**Order of guards in `rescue`:** the new check runs right after `FeeTooHigh`, so every existing test keeps its error.
`max_fee` is a ceiling: Circle may keep less, so counting the full `max_fee` errs on the safe side.
`total_rescued` keeps counting `amount` only (account layout unchanged, no new fields).

**Keeper sizing:** `amount = min(vault, maxPerRescue, hourlyLeft − min(maxFeeCap, hourlyLeft × 500 / 10 500))`, so
`amount + maxFee <= hourlyLeft` for any fee the program accepts; `hourlyLeft` is read from `window_spent`, which now
already includes fees. `RESCUE_WINDOW_SECS` and the new bps constant are mirrored with a source comment.

Files touched: the five program/SDK/keeper files above, `tests/program/rescue.test.ts`,
`tests/program/sandbox.test.ts` (amounts only), `tests/unit/keeper-rescue.test.ts`, three docs. No new files.

**Fixture amounts:** sandbox.test.ts uses 5 USDC rescues with the default 0.3 USDC fee (6%) to reach `Cooldown`,
`StalePrice` and `InvalidPriceAccount`; the new check runs before those, so they move to 10 USDC (unrealistic
before: a 0.3 fee on 5 USDC). rescue.test.ts's rate-limit test changes its `windowSpent` assertion to include fees.

## Done when

- [ ] `tests/program/rescue.test.ts` "rescue refuses a max_fee over 5% of the amount": 20 USDC with 1.01 USDC fee →
      `FeeOverAmountShare` (cap raised for the case); exactly 5% passes; vault unchanged on failure.
- [ ] `tests/program/rescue.test.ts` "rescue counts max_fee in the hourly cap": a rescue whose amount fits but
      amount + max_fee exceeds `max_per_hour` → `OverHourlyCap`; `window_spent` equals amount + max_fee.
- [ ] `tests/program/rescue.test.ts` and `tests/program/sandbox.test.ts`: every existing test passes, with only the
      amount and `windowSpent` changes listed above.
- [ ] `tests/unit/keeper-rescue.test.ts` "maxFee is clamped to 5% of the amount": the send's `maxFee` passes the
      program rule, `fast: false`; and "skips with fee_share when 5% is under the forward fee": no send, event emitted.
- [ ] `tests/unit/keeper-rescue.test.ts` "amount + maxFee fits hourlyLeft": sized amount plus fee ≤ `hourlyLeft`.
- [ ] `tests/unit/docs.test.ts` still passes (error codes in docs/program.md match `ERR`, incl. 6021).
- [ ] docs/security-model.md keeper-stolen section and Limits state the new bound; docs/program.md guard table has the
      new row; marketing 07-from-the-build.md has one row with the bound.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `test:program` (after `anchor build --arch v0` / `npm run build:sandbox`),
`lint:rust`. Feature-specific: the `ERR` mirror matches `errors.rs` order (docs.test.ts / sdk.test.ts).

## Risks and open questions

- **F-16 in parallel** also appends an error variant: whichever merges second renumbers its variant (6022) in
  `errors.rs`, `ERR` and docs/program.md on rebase. Keep this diff to the rescue path.
- **Fee quotes move.** If Circle's forward fee rises, the break-even size rises with it (about 6 × the forward fee);
  the keeper re-checks per quote, so it degrades to standard or skip, never to a refused transaction.
- **Double counting.** Circle takes the fee out of `amount`, so counting `amount + max_fee` makes `max_per_hour`
  slightly stricter than the USDC that actually leaves the vault. Intended: fees become part of the owner's budget.

## Plan

Read-through findings that shape it: the rate-limit test's `again(3600, 5)` (5 USDC, 0.3 fee = 6%) would now fail
with `FeeOverAmountShare`, so it moves to 10 USDC (vault 15 → 10, the `InsufficientReserve` probe 16 → 11,
`totalRescued` 75 → 80, `windowSpent` 5 → 10.3). Every other existing program call either fails an earlier guard
(`Paused`, `FeeTooHigh`, `OverRescueCap`, `NotKeeper`) or sends ≥ 11 USDC with 0.3 (≤ 2.7%). Keeper sizing must
round the fee room **up** (`ceil(h × 500 / 10 500)`): with floor, `hourlyLeft ≡ 20 (mod 21)` gives
`amount + maxFee = hourlyLeft + 1`.

### Steps

1. **Program** (one commit, ~15 lines):
   - `programs/talos/src/constants.rs` (+3): `MAX_FEE_BPS_OF_AMOUNT: u64 = 500` with the 1 bp + 0.248 USDC rationale.
   - `programs/talos/src/errors.rs` (+2): `FeeOverAmountShare` after `SandboxOnly` (6021), `#[msg]` stating the 5%.
   - `programs/talos/src/lib.rs` `rescue` (+6/−1): after `FeeTooHigh`,
     `require!((max_fee as u128) * 10_000 <= (amount as u128) * MAX_FEE_BPS_OF_AMOUNT as u128, FeeOverAmountShare)`;
     window `checked_add(amount)` → `checked_add(amount).and_then(|s| s.checked_add(max_fee))`. Touch nothing else.
   - `programs/talos/src/state.rs` (±1): `max_per_hour` doc: "Most USDC (amount plus `max_fee`) a fixed one-hour
     window (`RESCUE_WINDOW_SECS`) can send."
2. **SDK** (+1): `sdk/src/program.ts` `ERR.FeeOverAmountShare: 6021`. Independent of 1 except for numbering.
3. **Program tests** (after 1-2, then `anchor build --arch v0` and `npm run build:sandbox`, ~35 lines):
   - `tests/program/rescue.test.ts`: two new tests (below) and the rate-limit fixture change above.
   - `tests/program/sandbox.test.ts`: the three `USDC(5)` rescues → `USDC(10)` (vault 80 still covers them).
4. **Keeper** (independent of 1-3, ~15 lines in `keeper/src/rescue.ts`):
   - `const MAX_FEE_BPS_OF_AMOUNT = 500n; // programs/talos/src/constants.rs`.
   - Sizing: `feeRoom = min(maxFeeCap, ceilDiv(hourlyLeft × 500, 10_500))`;
     `amount = min(vault, maxPerRescue, hourlyLeft − feeRoom)` (guard `hourlyLeft > feeRoom`, else 0 → existing
     `refused_cap`).
   - After the quote: `shareCap = amount × 500 / 10_000`; if `shareCap < quote.forwardFeeHigh` emit
     `rescue_skipped { reason: "fee_share", amount, shareCap, forwardFeeHigh }`, log line `error: "fee_share"`, no
     send; else `maxFee = min(quote.maxFee, maxFeeCap, shareCap)`, `fast` stays `maxFee === quote.maxFee`.
   - Add `reason?: "fee_share"` to the event type in `keeper/src/events.ts` (or wherever `rescue_skipped` is typed).
5. **Keeper tests** (after 4, ~45 lines in `tests/unit/keeper-rescue.test.ts`): three new tests (below); the
   existing "amount is min(...)" hourly case expects `20 USDC − 952_381n` (ceil of 20e6/21) instead of 20 USDC.
6. **Docs** (independent, ~25 lines):
   - `docs/program.md`: guard table row `max_fee × 10 000 > amount × 500` → `FeeOverAmountShare`; error list adds
     `FeeOverAmountShare` 6021; the hourly row says amount + `max_fee`.
   - `docs/security-model.md`: "Fee" bullet (line ~65) and keeper-stolen bullet (~87-93) replace the 720 USDC/h
     text with: fees per rescue ≤ 5% of `amount`, and amount + fees ≤ `max_per_hour`, so a stolen key burns at most
     500/10 500 ≈ 4.8% of `max_per_hour` per window (2 × that across a window boundary); drop "not in this repo yet".
     Limits bullet (~134) restated the same way.
   - `docs/keeper.md`: event table `rescue_skipped` gains `reason: "fee_share"`; sizing sentence mentions the fee room.
   - Outside the repo (not committed): `tasks/marketing/07-from-the-build.md` one row: "A stolen keeper key can lose
     at most 5% of what each rescue moves to Circle fees, and principal plus fees stay inside the owner's hourly cap
     (≤ 4.8% of `max_per_hour` per hour)". `tasks/01-implementation.md`: B-15 demo rescue ≥ 10 USDC.
7. **Gate**: `npm run lint`, `typecheck`, `test:unit`, `test:program`, `lint:rust`; then PR per CONTRIBUTING.md.

Independent: 1+2 (program/SDK), 4+5 (keeper), 6 (docs). 3 needs 1-2 and the build. Total ~140 lines incl. tests.

### Test cases

| Done-when / guard                      | File: test                                                                                                                  | Asserts                                                                                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| fee share                              | rescue.test.ts "rescue refuses a max_fee over 5% of the amount" (setup with `maxFeeCap: USDC(2)`)                            | 20 USDC / 1.000001 → `FeeOverAmountShare`, vault 90; 20 / exactly 1.0 → ok, vault 70                                                               |
| fees in hourly cap                     | rescue.test.ts "rescue counts max_fee in the hourly cap"                                                                    | 50 / 0.3 ok; after cooldown 29.8 / 0.3 (amount fits 80, amount + fee 80.4 does not) → `OverHourlyCap`; `windowSpent` = 50.3                        |
| existing tests unchanged               | rescue.test.ts, sandbox.test.ts                                                                                             | all pass; only the 5 → 10 USDC amounts and derived balances/`windowSpent` change                                                                   |
| keeper clamp                           | keeper-rescue.test.ts "maxFee is clamped to 5% of the amount" (vault 8 USDC, quote forward 0.35, cap 1)                    | `sends[0].maxFee` = 0.4 USDC, `maxFee × 10 000 ≤ amount × 500`, `fast: false`                                                                     |
| keeper skip                            | keeper-rescue.test.ts "skips with fee_share when 5% is under the forward fee" (vault 3 USDC)                               | no send, one `rescue_skipped` with `reason: "fee_share"`, no top-up                                                                                |
| keeper hourly sizing                   | keeper-rescue.test.ts "amount + maxFee fits hourlyLeft" (hourlyLeft 20 USDC, 21 000 020 base units, and one where cap binds) | each `amount + maxFee ≤ hourlyLeft` and `maxFee × 10 000 ≤ amount × 500`                                                                          |
| ERR mirror / docs codes                | docs.test.ts, program-sdk.test.ts (existing)                                                                                | 6021 in `ERR`, errors.rs order and docs/program.md agree                                                                                          |

### Rebase note (F-16)

Whichever of F-15/F-16 merges second renumbers its appended error (6022) in `errors.rs`, `ERR` and docs/program.md;
in `rescue` the F-15 hunks are the fee-share `require!` and the window `checked_add`, nothing else.
