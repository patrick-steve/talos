//! The `Reserve` account, its owner-chosen `ReserveParams`, the `AlarmUpdated` and `RescueSent` events and the
//! judge sandbox's `MockPrice`.
//! Field order is the on-chain layout: never reorder (docs/program.md has the byte table).
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::ReserveError;

pub const SIDE_LONG: u8 = 0;
pub const SIDE_SHORT: u8 = 1;

/// Owner-chosen rules. Validated on every write. 110 bytes Borsh.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, Debug, PartialEq)]
pub struct ReserveParams {
    /// The only key allowed to call `rescue` (and nudge the alarm within bounds).
    pub keeper: Pubkey,
    /// Pyth feed id for the protected market (e.g. SOL/USD).
    pub pyth_feed_id: [u8; 32],
    /// 0 = long (rescue when price falls to the alarm), 1 = short (rescue when it rises to it).
    pub side: u8,
    /// Alarm price in USD with 8 decimals.
    pub alarm_price_e8: u64,
    /// Slack between Pyth and Hyperliquid's mark price, in bps.
    pub price_tolerance_bps: u16,
    /// Oldest acceptable Pyth publish time, in seconds.
    pub max_price_age_secs: u32,
    /// Most USDC (base units) a single rescue can send.
    pub max_per_rescue: u64,
    /// Most USDC (amount plus `max_fee`) a fixed one-hour window (`RESCUE_WINDOW_SECS`) can send.
    pub max_per_hour: u64,
    /// Minimum seconds between rescues (one transfer in flight).
    pub cooldown_secs: u32,
    /// Most Circle `maxFee` the keeper may set per rescue (USDC base units).
    pub max_fee_cap: u64,
    /// How far the keeper may move the alarm from its anchor per `ALARM_WINDOW_SECS`, in bps.
    pub keeper_alarm_move_bps: u16,
    /// Read by the keeper: may it shrink the position if the reserve runs out.
    pub shrink_opt_in: bool,
}

impl ReserveParams {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.side == SIDE_LONG || self.side == SIDE_SHORT,
            ReserveError::InvalidParams
        );
        require!(self.alarm_price_e8 > 0, ReserveError::InvalidParams);
        require!(
            self.price_tolerance_bps <= MAX_PRICE_TOLERANCE_BPS,
            ReserveError::InvalidParams
        );
        require!(
            (MIN_PRICE_AGE_SECS..=MAX_PRICE_AGE_SECS).contains(&self.max_price_age_secs),
            ReserveError::InvalidParams
        );
        require!(
            self.max_per_rescue > 0 && self.max_per_hour >= self.max_per_rescue,
            ReserveError::InvalidParams
        );
        require!(
            self.cooldown_secs >= MIN_COOLDOWN_SECS,
            ReserveError::InvalidParams
        );
        require!(self.max_fee_cap <= MAX_FEE_CAP, ReserveError::InvalidParams);
        require!(
            self.keeper_alarm_move_bps <= MAX_KEEPER_ALARM_MOVE_BPS,
            ReserveError::InvalidParams
        );
        require!(
            self.keeper != Pubkey::default(),
            ReserveError::InvalidParams
        );
        Ok(())
    }
}

/// PDA `["reserve", owner, hl_recipient, pyth_feed_id]`. 8 discriminator + 256 = 264 bytes.
#[account]
#[derive(InitSpace)]
pub struct Reserve {
    pub owner: Pubkey,
    /// HyperCore address that every rescue credits. Set once at init, never changeable.
    pub hl_recipient: [u8; 20],
    pub mint: Pubkey,
    pub bump: u8,
    pub params: ReserveParams,
    pub paused: bool,
    pub window_start: i64,
    pub window_spent: u64,
    pub last_rescue_ts: i64,
    pub last_alarm_update_ts: i64,
    pub rescue_count: u32,
    pub total_rescued: u64,
    /// The alarm when the keeper's current drift window started (or the owner last set it).
    pub alarm_anchor_e8: u64,
    pub alarm_window_start: i64,
}

impl Reserve {
    /// Start a new keeper drift window from the current alarm.
    pub fn reanchor(&mut self, now: i64) {
        self.alarm_anchor_e8 = self.params.alarm_price_e8;
        self.alarm_window_start = now;
    }
}

#[event]
pub struct AlarmUpdated {
    pub reserve: Pubkey,
    pub by_keeper: bool,
    pub old_alarm_price_e8: u64,
    pub new_alarm_price_e8: u64,
}

#[event]
pub struct RescueSent {
    pub reserve: Pubkey,
    pub owner: Pubkey,
    pub hl_recipient: [u8; 20],
    pub amount: u64,
    pub max_fee: u64,
    pub pyth_price_e8: u64,
    pub pyth_publish_time: i64,
    pub alarm_price_e8: u64,
    pub rescue_count: u32,
}

/// Judge sandbox only (devnet build with the `sandbox` feature): a price the reserve's owner or keeper can set,
/// read by `rescue` in place of Pyth. Mainnet builds never accept it. PDA `["mock_price", reserve]`, 56 bytes.
#[account]
#[derive(InitSpace)]
pub struct MockPrice {
    pub reserve: Pubkey,
    pub price_e8: u64,
    pub publish_time: i64,
}

pub const MOCK_PRICE_SEED: &[u8] = b"mock_price";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_sizes() {
        assert_eq!(ReserveParams::INIT_SPACE, 110);
        assert_eq!(8 + Reserve::INIT_SPACE, 264);
        assert_eq!(8 + MockPrice::INIT_SPACE, 56);
    }
}
