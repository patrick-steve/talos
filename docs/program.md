# Talos program: accounts and owner instructions

The on-chain side of Talos (`programs/talos`, id `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`). This page covers the
reserve and the owner instructions (F-01); `rescue` lands with F-05. The TypeScript client is `sdk/src/program.ts`.

## Accounts

| Account   | Address                                       | Size      |
| --------- | --------------------------------------------- | --------- |
| `Reserve` | PDA `["reserve", owner, hl_recipient (20 B)]` | 248 bytes |
| vault     | the reserve's USDC associated token account   | 165 bytes |

One reserve per owner and HyperCore address. The recipient is part of the address and can never change. The mint is
pinned to Circle USDC (`EPjF…Dt1v` on mainnet, `4zMM…ncDU` with the `devnet` feature).

`Reserve` layout (Borsh, little endian):

| Offset | Field                  | Type       | Notes                                          |
| -----: | ---------------------- | ---------- | ---------------------------------------------- |
|      0 | discriminator          | `[u8; 8]`  | `sha256("account:Reserve")[..8]`               |
|      8 | `owner`                | `Pubkey`   |                                                |
|     40 | `hl_recipient`         | `[u8; 20]` | HyperCore address every rescue credits         |
|     60 | `mint`                 | `Pubkey`   | USDC                                           |
|     92 | `bump`                 | `u8`       |                                                |
|     93 | `params`               | 110 bytes  | `ReserveParams`, below                         |
|    203 | `paused`               | `bool`     | blocks `rescue` only                           |
|    204 | `window_start`         | `i64`      | rescue rate-limit window (F-05)                |
|    212 | `window_spent`         | `u64`      |                                                |
|    220 | `last_rescue_ts`       | `i64`      |                                                |
|    228 | `last_alarm_update_ts` | `i64`      | set at init and on every alarm or params write |
|    236 | `rescue_count`         | `u32`      |                                                |
|    240 | `total_rescued`        | `u64`      |                                                |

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

| Instruction     | Signer          | Args                             | Accounts                                                              | Guards and errors                                                                                                               |
| --------------- | --------------- | -------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `init_reserve`  | owner (pays)    | `hl_recipient: [u8; 20], params` | owner, reserve, mint, vault, token, associated token, system programs | zero recipient `InvalidRecipient`; mint ≠ USDC 2012 (`ConstraintAddress`); `validate`                                           |
| `deposit`       | owner           | `amount: u64`                    | owner, reserve, vault, owner_token, token program                     | `has_one = owner` 2001; zero `ZeroAmount`; vault and owner_token checked by mint and authority                                  |
| `withdraw`      | owner           | `amount: u64`                    | same as `deposit`                                                     | 2001; `ZeroAmount`; more than the vault `InsufficientReserve`; owner_token not the owner's 2015. **Ignores `paused`.**          |
| `update_params` | owner           | `params`                         | owner, reserve                                                        | 2001; `validate`. Emits `AlarmUpdated { by_keeper: false }` when the alarm changes                                              |
| `set_paused`    | owner           | `paused: bool`                   | owner, reserve                                                        | 2001                                                                                                                            |
| `update_alarm`  | owner or keeper | `alarm_price_e8: u64`            | signer, reserve                                                       | zero `InvalidParams`; anyone else `NotOwnerOrKeeper`; keeper step > `keeper_alarm_move_bps` or < 30 s apart `AlarmMoveTooLarge` |

The keeper changes or loses its key only through the owner's `update_params`. There is no admin instruction: the owner can
always withdraw, paused or not, and nobody else can move funds.

## Errors

`ReserveError` codes are 6000 + variant index; the SDK mirrors them as `ERR`:

`InvalidParams` 6000, `InvalidRecipient` 6001, `NotKeeper` 6002, `NotOwnerOrKeeper` 6003, `Paused` 6004,
`ZeroAmount` 6005, `OverRescueCap` 6006, `OverHourlyCap` 6007, `InsufficientReserve` 6008, `FeeTooHigh` 6009,
`Cooldown` 6010, `InvalidPriceAccount` 6011, `PriceNotFullyVerified` 6012, `WrongPriceFeed` 6013, `StalePrice` 6014,
`InvalidPrice` 6015, `AlarmNotCrossed` 6016, `AlarmMoveTooLarge` 6017, `WrongProgram` 6018, `Overflow` 6019.
6002, 6004 and 6006–6016, 6018–6019 are used by `rescue` (F-05). Anchor's own constraint errors keep their codes:
2001 `ConstraintHasOne`, 2012 `ConstraintAddress`, 2015 `ConstraintTokenOwner`.
