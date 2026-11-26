//! Minimal reader for Pyth's PriceUpdateV2 account, so the program doesn't depend on the
//! receiver SDK crate (whose Anchor version pins tend to conflict).
//!
//! Layout (Borsh): disc[8] | write_authority[32] | verification_level (0 = Partial{u8}, 1 = Full)
//! | feed_id[32] | price i64 | conf u64 | exponent i32 | publish_time i64 | prev_publish_time i64
//! | ema_price i64 | ema_conf u64 | posted_slot u64
//! Checked against mainnet account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE on 2026-11-26.
use anchor_lang::prelude::*;

use crate::constants::PYTH_RECEIVER;
use crate::errors::ReserveError;

/// sha256("account:PriceUpdateV2")[..8]: https://github.com/pyth-network/pyth-crosschain (pyth_solana_receiver_sdk).
pub const PRICE_UPDATE_V2_DISC: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

pub struct PythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub exponent: i32,
    pub publish_time: i64,
}

pub fn read_price_update(acc: &AccountInfo) -> Result<PythPrice> {
    require_keys_eq!(*acc.owner, PYTH_RECEIVER, ReserveError::InvalidPriceAccount);
    let d = acc.try_borrow_data()?;
    require!(d.len() > 8 + 32, ReserveError::InvalidPriceAccount);
    require!(
        d[..8] == PRICE_UPDATE_V2_DISC,
        ReserveError::InvalidPriceAccount
    );
    let mut o = 8 + 32;
    match d[o] {
        1 => o += 1,
        0 => return err!(ReserveError::PriceNotFullyVerified),
        _ => return err!(ReserveError::InvalidPriceAccount),
    }
    require!(
        d.len() >= o + 32 + 8 + 8 + 4 + 8,
        ReserveError::InvalidPriceAccount
    );
    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&d[o..o + 32]);
    o += 32;
    let price = i64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    o += 8 + 8; // skip conf
    let exponent = i32::from_le_bytes(d[o..o + 4].try_into().unwrap());
    o += 4;
    let publish_time = i64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    Ok(PythPrice {
        feed_id,
        price,
        exponent,
        publish_time,
    })
}

/// Pyth price -> USD with 8 decimals.
pub fn to_e8(price: i64, exponent: i32) -> Result<u64> {
    require!(price > 0, ReserveError::InvalidPrice);
    let p = price as u128;
    let shift = exponent + 8;
    let v = if shift >= 0 {
        require!(shift <= 18, ReserveError::InvalidPrice);
        p.checked_mul(10u128.pow(shift as u32))
            .ok_or(ReserveError::Overflow)?
    } else {
        require!(shift >= -18, ReserveError::InvalidPrice);
        p / 10u128.pow((-shift) as u32)
    };
    require!(v > 0 && v <= u64::MAX as u128, ReserveError::InvalidPrice);
    Ok(v as u64)
}

/// Long: rescue when price <= alarm * (1 + tol). Short: when price >= alarm * (1 - tol).
pub fn alarm_crossed(side: u8, price_e8: u64, alarm_e8: u64, tol_bps: u16) -> bool {
    let price = price_e8 as u128;
    let alarm = alarm_e8 as u128;
    let tol = tol_bps as u128;
    if side == crate::state::SIDE_LONG {
        price * 10_000 <= alarm * (10_000 + tol)
    } else {
        price * 10_000 >= alarm * (10_000 - tol)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_exponents() {
        assert_eq!(to_e8(7_113_467_945, -8).unwrap(), 7_113_467_945);
        assert_eq!(to_e8(71_134_679_450, -9).unwrap(), 7_113_467_945);
        assert_eq!(to_e8(7_113, 0).unwrap(), 711_300_000_000);
        assert!(to_e8(0, -8).is_err());
        assert!(to_e8(-5, -8).is_err());
    }

    #[test]
    fn crossing_rules() {
        // long, alarm 100.00, 50 bps tolerance -> fires at or below 100.50
        assert!(alarm_crossed(0, 10_050_000_000, 10_000_000_000, 50));
        assert!(!alarm_crossed(0, 10_051_000_000, 10_000_000_000, 50));
        // short, alarm 100.00 -> fires at or above 99.50
        assert!(alarm_crossed(1, 9_950_000_000, 10_000_000_000, 50));
        assert!(!alarm_crossed(1, 9_949_000_000, 10_000_000_000, 50));
    }
}
