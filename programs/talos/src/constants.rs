//! Seeds, the USDC mint and the hard bounds on owner-chosen parameters (docs/program.md).
use anchor_lang::prelude::*;

pub const RESERVE_SEED: &[u8] = b"reserve";

/// Circle USDC: https://developers.circle.com/stablecoins/usdc-contract-addresses
#[cfg(not(feature = "devnet"))]
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
#[cfg(feature = "devnet")]
pub const USDC_MINT: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");

/// Pyth vs. Hyperliquid mark price slack (measured gap is about 0.1%); more lets rescues fire early.
pub const MAX_PRICE_TOLERANCE_BPS: u16 = 200;
/// Fresher than 5 s is rarely landable; older than 2 min no longer proves where the market is.
pub const MIN_PRICE_AGE_SECS: u32 = 5;
pub const MAX_PRICE_AGE_SECS: u32 = 120;
/// Rescues at least 10 s apart: one CCTP fast transfer in flight at a time.
pub const MIN_COOLDOWN_SECS: u32 = 10;
/// 2 USDC per rescue: Circle usually charges the full `maxFee`, so this caps what a keeper can burn.
pub const MAX_FEE_CAP: u64 = 2_000_000;
/// A keeper alarm step is at most 20% of the current alarm...
pub const MAX_KEEPER_ALARM_MOVE_BPS: u16 = 2_000;
/// ...and steps are at least 30 s apart, so a keeper can't chain them in one burst.
pub const KEEPER_ALARM_UPDATE_INTERVAL_SECS: i64 = 30;
