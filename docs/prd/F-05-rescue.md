# F-05: `rescue`: fresh Pyth check, caps, on-chain hook, CCTP V2 CPI

**Task:** B-12, B-13 (rescue guards) in tasks/01-implementation.md · **Depends on:** F-01, F-02 · **PR:** <#, filled at ship>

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
| rolling-hour spent + amount > `max_per_hour`                | `OverHourlyCap` 6007         |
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
