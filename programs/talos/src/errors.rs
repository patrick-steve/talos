//! Program errors. Order is the ABI: Anchor numbers them 6000 + index, and the SDK's `ERR` mirrors it.
use anchor_lang::prelude::*;

#[error_code]
pub enum ReserveError {
    #[msg("Parameters are out of bounds")]
    InvalidParams,
    #[msg("Hyperliquid recipient cannot be the zero address")]
    InvalidRecipient,
    #[msg("Signer is not this reserve's keeper")]
    NotKeeper,
    #[msg("Signer is neither the owner nor the keeper")]
    NotOwnerOrKeeper,
    #[msg("Reserve is paused")]
    Paused,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Amount exceeds the per-rescue cap")]
    OverRescueCap,
    #[msg("Amount exceeds the hourly cap")]
    OverHourlyCap,
    #[msg("Not enough USDC in the reserve")]
    InsufficientReserve,
    #[msg("maxFee exceeds the owner's cap or the amount")]
    FeeTooHigh,
    #[msg("A rescue was sent too recently")]
    Cooldown,
    #[msg("Price account is not a Pyth PriceUpdateV2")]
    InvalidPriceAccount,
    #[msg("Price update is not fully verified")]
    PriceNotFullyVerified,
    #[msg("Price feed does not match this reserve's market")]
    WrongPriceFeed,
    #[msg("Price update is too old")]
    StalePrice,
    #[msg("Price is non-positive or out of range")]
    InvalidPrice,
    #[msg("Price has not crossed the alarm level")]
    AlarmNotCrossed,
    #[msg("Keeper alarm update is too large or too frequent")]
    AlarmMoveTooLarge,
    #[msg("Wrong program account passed for a CPI")]
    WrongProgram,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Sandbox instruction: only available in the devnet sandbox build")]
    SandboxOnly,
    #[msg("maxFee exceeds MAX_FEE_BPS_OF_AMOUNT of the amount")]
    FeeOverAmountShare,
    #[msg("The Pyth feed is part of the reserve's address and cannot change")]
    FeedIdImmutable,
}
