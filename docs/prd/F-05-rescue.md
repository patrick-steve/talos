# F-05: `rescue`: fresh Pyth check, caps, on-chain hook, CCTP V2 CPI

**Task:** B-12, B-13 (rescue guards) in tasks/01-implementation.md · **Depends on:** F-01, F-02 · **PR:** [#7](https://github.com/patrick-steve/talos/pull/7)

## What it is

The one instruction that moves a trader's backup USDC. The keeper calls `rescue(amount, max_fee)` with a Pyth
`PriceUpdateV2` account. The program checks the price is fully verified, fresh, for the reserve's market and past
the owner's alarm, checks the owner's caps, then CPIs Circle's CCTP V2 `depositForBurnWithHook` (fast finality) so
the USDC is burned on Solana and credited by Circle's CctpForwarder to the trader's own HyperCore perps balance. The
hook bytes are built on-chain from the reserve's stored `hl_recipient`. It emits `RescueSent`.

## Why the system needs it

Without it the reserve is a vault with no way out but the owner's withdraw: nothing happens before a liquidation.
It is also the whole security story: the keeper is a hot key, so every limit on what it can do must be enforced
here, not in the keeper. The keeper cannot pass a recipient, a domain or a hook; the worst a stolen keeper key can do
is send capped amounts, at most `max_fee_cap` in fees each, to the trader's own account, and only while the market
really is at the alarm. Used by the keeper (F-11), the SDK's `onRescue` (F-10) and the judge sandbox (F-09).

## Scope

**In:**

- `programs/talos/src/pyth.rs`: `PRICE_UPDATE_V2_DISC`, `read_price_update` (owner = Pyth receiver, discriminator,
  `Full` verification only, feed id, spot `price` not EMA, `publish_time`), `to_e8`, `alarm_crossed`, with the
  prototype's `#[cfg(test)]` unit tests.
- `programs/talos/src/cctp.rs`: `DEPOSIT_FOR_BURN_WITH_HOOK_DISC`, `hypercore_hook`, `evm_to_bytes32`,
  `instruction_data`, `BurnAccounts`, `deposit_for_burn_with_hook` (18 metas, reserve PDA signs), with unit tests.
- `constants.rs`: `TOKEN_MESSENGER_MINTER_V2`, `MESSAGE_TRANSMITTER_V2`, `PYTH_RECEIVER`, `HYPEREVM_DOMAIN = 19`,
  `FAST_FINALITY = 1000`, `PERPS_DEX = 0`, `CCTP_FORWARDER` (mainnet / `devnet` feature), `RESCUE_WINDOW_SECS =
3600`, each with a source link.
- `lib.rs`: `rescue(amount, max_fee)`, the `Rescue` accounts struct and the `RescueSent` event, exactly as the
  prototype (names, arg order, account order, event fields), plus `read_rescue_price` without the sandbox branch.
- `sdk/src/program.ts`: `DISC.rescue`, `DISC.rescueSentEvent`, `rescueIx`, `RescueSent` type and `parseRescueSent`.
- `tests/program/rescue.test.ts`, `tests/unit/program-sdk.test.ts` (discriminators), `docs/program.md` rescue section.

**Out (and where it goes instead):**

- `sandbox_set_price`, `MockPrice` and the sandbox branch of `read_rescue_price`: F-09.
- High-level SDK `protect()` / `onRescue()`: F-10. Keeper executor, Iris fee quote, credit watch: F-11.
- Jupiter Lend (unlend before rescue): B-14, deferred. Sweep back: F-06.

## Design

Ported from `margin-reserve/programs/margin_reserve/src/{pyth,cctp,constants,lib}.rs` and `sdk/src/program.ts`;
discriminators unchanged (`rescue` = sha256("global:rescue")[..8], `RescueSent` = sha256("event:RescueSent")[..8]).

PriceUpdateV2 (Borsh, from pyth-crosschain `pyth_solana_receiver_sdk::price_update`): disc[8] | write_authority[32] |
verification_level (0 = Partial{num_signatures u8}, 1 = Full) | feed_id[32] | price i64 | conf u64 | exponent i32 |
publish_time i64 | prev_publish_time i64 | ema_price i64 | ema_conf u64 | posted_slot u64.

Guard order in the handler, one error each (codes from F-01's enum):

| Guard                                                       | Error                        |
| ----------------------------------------------------------- | ---------------------------- |
| reserve paused                                              | `Paused` 6004                |
| signer ≠ `params.keeper` (incl. a revoked keeper)           | `NotKeeper` 6002             |
| `amount == 0`                                               | `ZeroAmount` 6005            |
| `amount > max_per_rescue`                                   | `OverRescueCap` 6006         |
| vault < amount                                              | `InsufficientReserve` 6008   |
| `max_fee > max_fee_cap` or `max_fee ≥ amount`               | `FeeTooHigh` 6009            |
| last rescue < `cooldown_secs` ago (one in flight)           | `Cooldown` 6010              |
| fixed-hour-window spent + amount > `max_per_hour`           | `OverHourlyCap` 6007         |
| not owned by Pyth receiver / bad disc / short data          | `InvalidPriceAccount` 6011   |
| partially verified update                                   | `PriceNotFullyVerified` 6012 |
| feed id ≠ `pyth_feed_id`                                    | `WrongPriceFeed` 6013        |
| non-positive or out-of-range price                          | `InvalidPrice` 6015          |
| `publish_time < now − max_price_age_secs`                   | `StalePrice` 6014            |
| long: price > alarm × (1 + tol); short: < alarm × (1 − tol) | `AlarmNotCrossed` 6016       |
| CCTP program accounts not Circle's IDs                      | `WrongProgram` 6018          |

CPI data and the 56-byte hook are exactly F-02's layout (`docs/cctp.md`): domain 19, mint recipient and destination
caller = forwarder, `min_finality` 1000, hook = `"cctp-forward"` | v0 | len 24 | `hl_recipient` | dex 0. The keeper
pays the MessageSent event rent and signs with a fresh event keypair.

## Done when

- [ ] A valid rescue runs through Circle's real mainnet CCTP V2 programs in LiteSVM: vault debited by exactly the
      amount, MessageSent owned by MessageTransmitterV2 contains `encodeHyperCoreHook(HL)` from `sdk/src/cctp.ts`,
      the forwarder as mint recipient and domain 19 (`tests/program/rescue.test.ts`).
- [ ] `parseRescueSent` returns the event with amount, price and recipient; reserve `rescue_count`,
      `total_rescued`, `window_spent` updated (`tests/program/rescue.test.ts`).
- [ ] One failing test per guard with its exact code: not crossed, stranger, revoked keeper, over per-rescue cap,
      fee over cap, fee ≥ amount, zero amount, stale price, wrong feed, partially verified, wrong price owner,
      cooldown, hourly cap, window reset after an hour succeeds, vault short, paused, wrong CCTP program id
      (`tests/program/rescue.test.ts`).
- [ ] `rescueIx` keys and data match the `Rescue` struct order; discriminators equal sha256 of their names
      (`tests/unit/program-sdk.test.ts`).
- [ ] Rust unit tests for `to_e8`, `alarm_crossed`, `hypercore_hook` layout and data length pass (`cargo test`).
- [ ] `docs/program.md` has the rescue section: accounts, guards table, why the hook is on-chain.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `test:program` (needs `anchor build --arch v0` and the mainnet `.so` fixtures),
`lint:rust`. Feature-specific: `cargo test -p talos` for the pyth/cctp unit tests; owner tests stay green.

## Risks and open questions

- LiteSVM fixtures are a mainnet snapshot of Circle's state; if Circle pauses or upgrades, re-run `fetch:fixtures`.
- Account size: the `Rescue` struct has 18 accounts plus compute budget; tests set 400k CU like the prototype.
- `max_fee` too low silently downgrades to a ~28 s standard transfer (F-02); the program only caps it from above.
- Pyth vs. HyperCore mark price can differ; `price_tolerance_bps` (≤ 2%) is the owner's slack, not a guarantee.

## Plan

Port from `margin-reserve` (`programs/margin_reserve/src/{pyth,cctp,constants,lib,state}.rs`, `sdk/src/program.ts`,
`tests/run.ts`). About 650 new lines in total, most of them tests.

### Steps

1. **Constants** (`programs/talos/src/constants.rs`, +25): `TOKEN_MESSENGER_MINTER_V2`, `MESSAGE_TRANSMITTER_V2`,
   `PYTH_RECEIVER`, `HYPEREVM_DOMAIN`, `FAST_FINALITY`, `PERPS_DEX`, `CCTP_FORWARDER` (mainnet / `devnet`),
   `RESCUE_WINDOW_SECS`, each with a Circle or Pyth source link.
2. **Pyth reader** (`programs/talos/src/pyth.rs`, new, ~95): `PRICE_UPDATE_V2_DISC`, `PythPrice`, `read_price_update`,
   `to_e8`, `alarm_crossed`, and the `scales_exponents` / `crossing_rules` unit tests, ported verbatim.
3. **CCTP CPI** (`programs/talos/src/cctp.rs`, new, ~140): `DEPOSIT_FOR_BURN_WITH_HOOK_DISC`, `hypercore_hook`,
   `evm_to_bytes32`, `instruction_data`, `BurnAccounts`, `deposit_for_burn_with_hook`, and the `hook_layout` /
   `data_length` unit tests, ported verbatim.
4. **Event** (`programs/talos/src/state.rs`, +13): `RescueSent { reserve, owner, hl_recipient, amount, max_fee,
pyth_price_e8, pyth_publish_time, alarm_price_e8, rescue_count }`; update the module header line.
5. **Instruction** (`programs/talos/src/lib.rs`, +150): `pub mod cctp; pub mod pyth;`, the `rescue(amount, max_fee)`
   handler in the guard order of the table above, the `Rescue` accounts struct in prototype order (keeper, reserve,
   vault, mint, price_update, message_sent_event_data, sender_authority_pda, denylist_account, message_transmitter,
   token_messenger, remote_token_messenger, token_minter, local_token, cctp_event_authority,
   message_transmitter_program, token_messenger_minter_program, token_program, system_program), and
   `read_rescue_price(acc, feed_id)` with no sandbox branch and no unused `reserve` argument (F-09 adds both back).
   Update the crate doc comment.
6. **Build** (WSL): `anchor build --arch v0`, `cargo test -p talos`, `npm run lint:rust`. Confirm the IDL's `rescue`
   and `RescueSent` discriminators equal the prototype's `[42, 111, 16, 88, 147, 101, 209, 62]` and
   `[185, 213, 33, 104, 227, 198, 176, 186]`.
7. **SDK** (`sdk/src/program.ts`, +50): `DISC.rescue`, `DISC.rescueSentEvent`; `rescueIx({ keeper, reserve,
priceUpdate, messageSentEventData, amount, maxFee, mint?, programId? })` using `cctpPdas` and the program ids from
   `sdk/src/cctp.ts`; a `RescueSent` interface and `parseRescueSent(logs)`. Update the header line.
8. **SDK unit tests** (`tests/unit/program-sdk.test.ts`, +35): add `rescue` to the discriminator table (args = u64
   amount | u64 max_fee); `rescueIx` has 18 keys in `Rescue` order with the right flags (keeper signer+writable,
   reserve, vault, mint, message_transmitter, local_token writable, event data signer+writable) and vault =
   `vaultAta(reserve)`; `DISC.rescueSentEvent` = sha256("event:RescueSent")[..8]; `parseRescueSent` decodes a
   hand-built `Program data:` line and skips other events.
9. **Program tests** (`tests/program/rescue.test.ts`, new, ~250): uses `createSvm`, `expectErrorCode` and `ERR`. A
   local `setPrice(h, addr, { price, publishTime?, feed?, full?, owner? })` writes a PriceUpdateV2 account exactly as
   the prototype does. `setup()` makes owner, keeper and stranger, a reserve with the prototype's params (alarm 70,
   tolerance 50 bps, age 60 s, 50 per rescue, 80 per hour, cooldown 30 s, fee cap 0.5) funded with 90 USDC, and a
   price of 69.9. `rescue(h, amount, maxFee?, signer?, price?)` signs with a fresh event keypair and returns the
   result. A fresh `setup()` per test, except the rate-limit sequence, which is one test run in order.
10. **Docs** (`docs/program.md`, +45): title and intro mention `rescue`; a `## Rescue` section with the args, the 18
    accounts and who checks each, the guards table (same order and codes as this PRD), the `RescueSent` fields, and
    why the hook is on-chain (the keeper key is hot, so recipient, domain, forwarder and dex come from the reserve and
    constants, never from the keeper). Fix the errors paragraph's "(F-05)" note.
11. **Checks**: `npm run lint`, `typecheck`, `test:unit`, `test:program`, `lint:rust`, `cargo test -p talos`; record
    counts for the PR body. Add any pitch-worthy number (compute used by a real CCTP rescue) to
    `tasks/marketing/07-from-the-build.md`.

### Test cases

| Done-when item           | Test (file)                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real CCTP happy path     | "a valid 20 USDC rescue burns through Circle's CCTP V2": ok; vault down exactly 20 USDC; MessageSent owned by `MESSAGE_TRANSMITTER_V2`; data contains `encodeHyperCoreHook(HL)`, `evmToPubkey(CCTP_FORWARDER_MAINNET)` and `[0,0,0,19]` |
| Event and counters       | same test: `parseRescueSent` gives amount 20, `pythPriceE8` 69.9e8, `hlRecipient` HL; `decodeReserve` gives `rescueCount` 1, `totalRescued` 20, `windowSpent` 20                                                                        |
| Guard failures           | one test each, table below (rescue.test.ts)                                                                                                                                                                                             |
| SDK keys, discriminators | step 8 (program-sdk.test.ts)                                                                                                                                                                                                            |
| Rust unit tests          | `scales_exponents`, `crossing_rules`, `hook_layout`, `data_length` (`cargo test -p talos`)                                                                                                                                              |
| Docs                     | review                                                                                                                                                                                                                                  |

Guard tests, each asserting `expectErrorCode(r, ERR.X)`:

| Case                                                                                                                                                             | Error                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| price 75, above alarm 70 + 0.5%                                                                                                                                  | `AlarmNotCrossed`                                  |
| stranger signs                                                                                                                                                   | `NotKeeper`                                        |
| owner `update_params` to a new keeper, the old keeper signs                                                                                                      | `NotKeeper`                                        |
| 51 USDC, over 50 per rescue                                                                                                                                      | `OverRescueCap`                                    |
| max_fee 0.6, over the 0.5 cap                                                                                                                                    | `FeeTooHigh`                                       |
| amount 0.3, max_fee 0.3 (fee ≥ amount)                                                                                                                           | `FeeTooHigh`                                       |
| amount 0                                                                                                                                                         | `ZeroAmount`                                       |
| publish_time 61 s old                                                                                                                                            | `StalePrice`                                       |
| BTC feed on a SOL reserve                                                                                                                                        | `WrongPriceFeed`                                   |
| verification level Partial                                                                                                                                       | `PriceNotFullyVerified`                            |
| price account owned by a stranger                                                                                                                                | `InvalidPriceAccount`                              |
| reserve paused by the owner                                                                                                                                      | `Paused`                                           |
| `rescueIx` with the TokenMessengerMinter key (index 15) swapped for another program id                                                                           | `WrongProgram`                                     |
| rate-limit sequence, one test: 20 ok; +5 s Cooldown; +30 s 50 ok (70 ≤ 80); +31 s 11 refused; +3600 s 5 ok (window reset); +31 s 16 with 15 in the vault refused | `Cooldown`, `OverHourlyCap`, `InsufficientReserve` |

### Independence

Steps 2, 3 and 4 are independent of each other (each needs step 1). Steps 7 and 10 can start at any time; step 8
needs only step 7. Step 9 needs steps 5 to 7 and a build. Step 11 runs last.
