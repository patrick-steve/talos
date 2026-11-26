//! Seeds, the USDC mint, Circle CCTP and Pyth addresses, and the hard bounds on owner-chosen parameters
//! (docs/program.md).
use anchor_lang::prelude::*;

pub const RESERVE_SEED: &[u8] = b"reserve";

/// Circle USDC: https://developers.circle.com/stablecoins/usdc-contract-addresses
#[cfg(not(feature = "devnet"))]
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
#[cfg(feature = "devnet")]
pub const USDC_MINT: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");

/// Pyth vs. Hyperliquid mark price slack; more lets rescues fire early.
pub const MAX_PRICE_TOLERANCE_BPS: u16 = 200;
/// Fresher than 5 s is rarely landable; older than 2 min no longer proves where the market is.
pub const MIN_PRICE_AGE_SECS: u32 = 5;
pub const MAX_PRICE_AGE_SECS: u32 = 120;
/// Rescues at least 10 s apart: one CCTP fast transfer in flight at a time.
pub const MIN_COOLDOWN_SECS: u32 = 10;
/// 2 USDC per rescue: Circle usually charges the full `maxFee`, so this caps what a keeper can burn.
pub const MAX_FEE_CAP: u64 = 2_000_000;
/// `max_fee` is at most 5% of `amount`, so a stolen keeper key burns at most that share of what it moves. Circle's
/// fast fee was 1 bp + 0.248 USDC forward fee on 2026-11-26 (docs/cctp.md); the keeper's 1.2x quote fits from ~6 USDC.
pub const MAX_FEE_BPS_OF_AMOUNT: u64 = 500;
/// Most a keeper may move the alarm from its window anchor (20%).
pub const MAX_KEEPER_ALARM_MOVE_BPS: u16 = 2_000;
/// Keeper alarm writes are at least 30 s apart: a rate limit; `ALARM_WINDOW_SECS` bounds the total.
pub const KEEPER_ALARM_UPDATE_INTERVAL_SECS: i64 = 30;
/// Chained steps stay within `keeper_alarm_move_bps` of the alarm at the start of this fixed window, so a stolen
/// keeper key can't walk the alarm far in minutes; the window restarts at the first keeper step after it expires.
pub const ALARM_WINDOW_SECS: i64 = 3_600;
/// Length of the fixed `max_per_hour` window; it restarts at the first rescue after it expires.
pub const RESCUE_WINDOW_SECS: i64 = 3_600;

/// Circle CCTP V2 programs, same ids on mainnet and devnet: https://developers.circle.com/cctp/solana-programs
pub const TOKEN_MESSENGER_MINTER_V2: Pubkey =
    pubkey!("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
pub const MESSAGE_TRANSMITTER_V2: Pubkey = pubkey!("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");

/// Pyth Solana receiver, owner of every PriceUpdateV2 account:
/// https://docs.pyth.network/price-feeds/contract-addresses/solana
pub const PYTH_RECEIVER: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// HyperEVM's CCTP domain: https://developers.circle.com/cctp/supported-domains
pub const HYPEREVM_DOMAIN: u32 = 19;
/// `min_finality` for a fast transfer: https://developers.circle.com/cctp/concepts/finality-and-block-confirmations
pub const FAST_FINALITY: u32 = 1000;
/// Forwarder `destinationDex` for the perps balance:
/// https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
pub const PERPS_DEX: u32 = 0;

/// Circle CctpForwarder on HyperEVM (mainnet 0xb21D…5757, testnet 0x02e3…E2a2):
/// https://developers.circle.com/cctp/references/hypercore-contract-addresses
#[cfg(not(feature = "devnet"))]
pub const CCTP_FORWARDER: [u8; 20] = [
    0xb2, 0x1d, 0x28, 0x1d, 0xed, 0xb1, 0x7a, 0xe5, 0xb5, 0x01, 0xf6, 0xaa, 0x82, 0x56, 0xfe, 0x38,
    0xc4, 0xe4, 0x57, 0x57,
];
#[cfg(feature = "devnet")]
pub const CCTP_FORWARDER: [u8; 20] = [
    0x02, 0xe3, 0x9e, 0xcb, 0x83, 0x68, 0xb4, 0x1b, 0xf6, 0x8f, 0xf9, 0x9f, 0xf3, 0x51, 0xac, 0x98,
    0x64, 0xe5, 0xe2, 0xa2,
];
