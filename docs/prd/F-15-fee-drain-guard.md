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
