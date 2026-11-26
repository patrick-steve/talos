# Talos program: accounts, owner instructions and rescue

The on-chain side of Talos (`programs/talos`, id `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`). This page covers the
reserve, the owner instructions (F-01), `rescue` (F-05) and the judge sandbox instruction (F-09,
[docs/sandbox.md](sandbox.md)). The TypeScript client is `sdk/src/program.ts`.

## Accounts

| Account     | Address                                            | Size      |
| ----------- | -------------------------------------------------- | --------- |
| `Reserve`   | PDA `["reserve", owner, hl_recipient (20 B)]`      | 264 bytes |
| vault       | the reserve's USDC associated token account        | 165 bytes |
| `MockPrice` | PDA `["mock_price", reserve]` (sandbox build only) | 56 bytes  |

One reserve per owner and HyperCore address. The recipient is part of the address and can never change. The mint is
pinned to Circle USDC (`EPjF…Dt1v` on mainnet, `4zMM…ncDU` with the `devnet` feature).

`Reserve` layout (Borsh, little endian):

| Offset | Field                  | Type       | Notes                                           |
| -----: | ---------------------- | ---------- | ----------------------------------------------- |
|      0 | discriminator          | `[u8; 8]`  | `sha256("account:Reserve")[..8]`                |
|      8 | `owner`                | `Pubkey`   |                                                 |
|     40 | `hl_recipient`         | `[u8; 20]` | HyperCore address every rescue credits          |
|     60 | `mint`                 | `Pubkey`   | USDC                                            |
|     92 | `bump`                 | `u8`       |                                                 |
|     93 | `params`               | 110 bytes  | `ReserveParams`, below                          |
|    203 | `paused`               | `bool`     | blocks `rescue` only                            |
|    204 | `window_start`         | `i64`      | start of the rescue hourly window               |
|    212 | `window_spent`         | `u64`      |                                                 |
|    220 | `last_rescue_ts`       | `i64`      |                                                 |
|    228 | `last_alarm_update_ts` | `i64`      | set at init and on every alarm or params write  |
|    236 | `rescue_count`         | `u32`      |                                                 |
|    240 | `total_rescued`        | `u64`      |                                                 |
|    248 | `alarm_anchor_e8`      | `u64`      | the alarm the keeper's drift band is centred on |
|    256 | `alarm_window_start`   | `i64`      | start of the keeper's hourly drift window       |

`ReserveParams`, in order: `keeper` Pubkey, `pyth_feed_id` [u8; 32], `side` u8, `alarm_price_e8` u64,
`price_tolerance_bps` u16, `max_price_age_secs` u32, `max_per_rescue` u64, `max_per_hour` u64, `cooldown_secs` u32,
`max_fee_cap` u64, `keeper_alarm_move_bps` u16, `shrink_opt_in` bool.

`ReserveParams::validate` runs on every write and fails with `InvalidParams` unless:

- `side` is 0 (long) or 1 (short), and `alarm_price_e8 > 0`
- `price_tolerance_bps ≤ 200`, and `5 ≤ max_price_age_secs ≤ 120`
- `0 < max_per_rescue ≤ max_per_hour`, and `cooldown_secs ≥ 10`
- `max_fee_cap ≤ 2_000_000` (2 USDC), and `keeper_alarm_move_bps ≤ 2000`
- `keeper` is not the default key

## Instructions

| Instruction         | Signer                 | Args                             | Accounts                                                              | Guards and errors                                                                                                                                                                                                                                                         |
| ------------------- | ---------------------- | -------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init_reserve`      | owner (pays)           | `hl_recipient: [u8; 20], params` | owner, reserve, mint, vault, token, associated token, system programs | zero recipient `InvalidRecipient`; mint ≠ USDC 2012 (`ConstraintAddress`); `validate`                                                                                                                                                                                     |
| `deposit`           | owner                  | `amount: u64`                    | owner, reserve, vault, owner_token, token program                     | `has_one = owner` 2001; zero `ZeroAmount`; vault and owner_token checked by mint and authority                                                                                                                                                                            |
| `withdraw`          | owner                  | `amount: u64`                    | same as `deposit`                                                     | 2001; `ZeroAmount`; more than the vault `InsufficientReserve`; owner_token not the owner's 2015. **Ignores `paused`.**                                                                                                                                                    |
| `update_params`     | owner                  | `params`                         | owner, reserve                                                        | 2001; `validate`. Emits `AlarmUpdated { by_keeper: false }` when the alarm changes                                                                                                                                                                                        |
| `set_paused`        | owner                  | `paused: bool`                   | owner, reserve                                                        | 2001                                                                                                                                                                                                                                                                      |
| `update_alarm`      | owner or keeper        | `alarm_price_e8: u64`            | signer, reserve                                                       | zero `InvalidParams`; anyone else `NotOwnerOrKeeper`; keeper < 30 s apart, or more than `keeper_alarm_move_bps` from the anchor (re-anchored to the current alarm when the keeper steps 1 h or more after the window start, and on every owner write) `AlarmMoveTooLarge` |
| `sandbox_set_price` | owner or keeper (pays) | `price_e8: u64`                  | signer, reserve, mock_price (`init_if_needed`), system program        | mainnet build always `SandboxOnly`; zero `InvalidPrice`; anyone else `NotOwnerOrKeeper`. Sets `publish_time` to the clock                                                                                                                                                 |

The keeper changes or loses its key only through the owner's `update_params`. There is no admin instruction: the owner can
always withdraw, paused or not, and nobody else can move funds.

## Rescue

`rescue(amount: u64, max_fee: u64)`, signed by the keeper and a fresh `message_sent_event_data` keypair. It reads a
Pyth `PriceUpdateV2`, checks it against the owner's alarm and caps, and CPIs Circle's TokenMessengerMinterV2
`deposit_for_burn_with_hook` with fast finality, the reserve PDA signing for the vault. Circle burns the USDC and
its CctpForwarder credits the owner's HyperCore perps balance ([docs/cctp.md](cctp.md)). Code:
`programs/talos/src/{lib,pyth,cctp}.rs`; SDK: `rescueIx`, `parseRescueSent`.

| #   | Account                          | Flags            | Checked by                                                                                            |
| --- | -------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| 0   | `keeper`                         | signer, writable | handler: equals `params.keeper`; pays the event rent                                                  |
| 1   | `reserve`                        | writable         | Anchor: owned by Talos, `Reserve` discriminator                                                       |
| 2   | `vault`                          | writable         | Anchor: the reserve's USDC ATA                                                                        |
| 3   | `mint`                           | writable         | Anchor: `reserve.mint`                                                                                |
| 4   | `price_update`                   |                  | `pyth.rs`: owner, discriminator, `Full`, feed id; sandbox build also takes this reserve's `MockPrice` |
| 5   | `message_sent_event_data`        | signer, writable | CCTP creates the MessageSent account here                                                             |
| 6   | `sender_authority_pda`           |                  | CCTP                                                                                                  |
| 7   | `denylist_account`               |                  | CCTP (seeds `["denylist_account", reserve]`)                                                          |
| 8   | `message_transmitter`            | writable         | CCTP                                                                                                  |
| 9   | `token_messenger`                |                  | CCTP                                                                                                  |
| 10  | `remote_token_messenger`         |                  | CCTP (domain 19)                                                                                      |
| 11  | `token_minter`                   |                  | CCTP                                                                                                  |
| 12  | `local_token`                    | writable         | CCTP                                                                                                  |
| 13  | `cctp_event_authority`           |                  | CCTP                                                                                                  |
| 14  | `message_transmitter_program`    |                  | Anchor: `CCTPV2Sm…beC`, else `WrongProgram`                                                           |
| 15  | `token_messenger_minter_program` |                  | Anchor: `CCTPV2vP…Qe`, else `WrongProgram`                                                            |
| 16  | `token_program`                  |                  | Anchor                                                                                                |
| 17  | `system_program`                 |                  | Anchor                                                                                                |

Guards, in the order the handler runs them:

| Guard                                                                           | Error                   |
| ------------------------------------------------------------------------------- | ----------------------- |
| reserve paused                                                                  | `Paused`                |
| signer ≠ `params.keeper` (also a keeper the owner replaced)                     | `NotKeeper`             |
| `amount == 0`                                                                   | `ZeroAmount`            |
| `amount > max_per_rescue`                                                       | `OverRescueCap`         |
| vault holds less than `amount`                                                  | `InsufficientReserve`   |
| `max_fee > max_fee_cap` or `max_fee ≥ amount`                                   | `FeeTooHigh`            |
| `max_fee × 10 000 > amount × MAX_FEE_BPS_OF_AMOUNT` (500, so over 5% of amount) | `FeeOverAmountShare`    |
| last rescue under `cooldown_secs` ago (one transfer in flight)                  | `Cooldown`              |
| window spent + `amount` + `max_fee` > `max_per_hour` (resets after 3600 s)      | `OverHourlyCap`         |
| price account not owned by the Pyth receiver, wrong discriminator, short        | `InvalidPriceAccount`   |
| partially verified update                                                       | `PriceNotFullyVerified` |
| feed id ≠ `pyth_feed_id`                                                        | `WrongPriceFeed`        |
| non-positive or out-of-range price                                              | `InvalidPrice`          |
| `publish_time < now − max_price_age_secs`                                       | `StalePrice`            |
| long: price > alarm × (1 + tol); short: price < alarm × (1 − tol)               | `AlarmNotCrossed`       |

The program reads the spot `price`, not the EMA, scaled to 8 decimals. `WrongProgram` comes from the account
constraints, so Anchor checks it before the handler runs. The hourly window is fixed, not rolling: it restarts at the
first rescue 3600 s after it began, so up to 2 × `max_per_hour` can go out across a window boundary.

`RescueSent { reserve, owner, hl_recipient, amount, max_fee, pyth_price_e8, pyth_publish_time, alarm_price_e8,
rescue_count }` is emitted after the CPI; `parseRescueSent(logs)` decodes it.

**Why the hook is built on-chain.** The keeper is a hot key. If it passed the CCTP instruction data, a stolen key could
name any recipient, domain or hook. Here the keeper passes only `amount` and `max_fee`: `cctp.rs` builds the domain
(19), the forwarder as both `mint_recipient` and `destination_caller`, fast finality and the 56-byte hook from the
reserve's stored `hl_recipient`, which is fixed at init and part of the reserve's address. So the worst a stolen
keeper key can do is send capped amounts, paying at most `max_fee_cap` in fees each, to the owner's own HyperCore
account, and only while a verified Pyth price is past the alarm (which the keeper itself can move at most
`keeper_alarm_move_bps` from its anchor per hour, see `update_alarm`).

## Errors

`ReserveError` codes are 6000 + variant index; the SDK mirrors them as `ERR`:

`InvalidParams` 6000, `InvalidRecipient` 6001, `NotKeeper` 6002, `NotOwnerOrKeeper` 6003, `Paused` 6004,
`ZeroAmount` 6005, `OverRescueCap` 6006, `OverHourlyCap` 6007, `InsufficientReserve` 6008, `FeeTooHigh` 6009,
`Cooldown` 6010, `InvalidPriceAccount` 6011, `PriceNotFullyVerified` 6012, `WrongPriceFeed` 6013, `StalePrice` 6014,
`InvalidPrice` 6015, `AlarmNotCrossed` 6016, `AlarmMoveTooLarge` 6017, `WrongProgram` 6018, `Overflow` 6019, `SandboxOnly` 6020 (`sandbox_set_price` outside the sandbox build), `FeeOverAmountShare` 6021.
6002, 6004–6016, 6018, 6019 and 6021 are used by `rescue`. Anchor's own constraint errors keep their codes:
2001 `ConstraintHasOne`, 2012 `ConstraintAddress`, 2015 `ConstraintTokenOwner`.
