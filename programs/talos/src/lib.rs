//! Talos: a per-trader USDC reserve on Solana that tops up the owner's HyperCore perps balance over CCTP V2.
//!
//! Owner-side rules enforced here:
//! - The HyperCore recipient is fixed at init and is part of the reserve's address.
//! - Owner-chosen parameters are checked against hard bounds on every write.
//! - The keeper may only nudge the alarm, by a bounded step at most every 30 s.
//! - No admin: the owner can always withdraw, even while paused. Nobody else can move funds.
//!
//! Instructions arrive feature by feature (see docs/prd/). Unaudited hackathon code.
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod constants;
pub mod errors;
pub mod state;

use constants::*;
use errors::ReserveError;
use state::*;

declare_id!("G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY");

#[program]
pub mod talos {
    use super::*;

    pub fn init_reserve(
        ctx: Context<InitReserve>,
        hl_recipient: [u8; 20],
        params: ReserveParams,
    ) -> Result<()> {
        require!(hl_recipient != [0u8; 20], ReserveError::InvalidRecipient);
        params.validate()?;
        let r = &mut ctx.accounts.reserve;
        r.owner = ctx.accounts.owner.key();
        r.hl_recipient = hl_recipient;
        r.mint = ctx.accounts.mint.key();
        r.bump = ctx.bumps.reserve;
        r.params = params;
        r.paused = false;
        r.window_start = 0;
        r.window_spent = 0;
        r.last_rescue_ts = 0;
        r.last_alarm_update_ts = Clock::get()?.unix_timestamp;
        r.rescue_count = 0;
        r.total_rescued = 0;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, ReserveError::ZeroAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.owner_token.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )
    }

    /// Owner only. Works while paused: the owner can always get their money out.
    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        require!(amount > 0, ReserveError::ZeroAmount);
        require!(
            ctx.accounts.vault.amount >= amount,
            ReserveError::InsufficientReserve
        );
        let r = &ctx.accounts.reserve;
        let seeds: &[&[u8]] = &[
            RESERVE_SEED,
            r.owner.as_ref(),
            r.hl_recipient.as_ref(),
            &[r.bump],
        ];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.reserve.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )
    }

    pub fn update_params(ctx: Context<OwnerOnly>, params: ReserveParams) -> Result<()> {
        params.validate()?;
        let r = &mut ctx.accounts.reserve;
        let old = r.params.alarm_price_e8;
        r.params = params;
        r.last_alarm_update_ts = Clock::get()?.unix_timestamp;
        if old != params.alarm_price_e8 {
            emit!(AlarmUpdated {
                reserve: r.key(),
                by_keeper: false,
                old_alarm_price_e8: old,
                new_alarm_price_e8: params.alarm_price_e8
            });
        }
        Ok(())
    }

    pub fn set_paused(ctx: Context<OwnerOnly>, paused: bool) -> Result<()> {
        ctx.accounts.reserve.paused = paused;
        Ok(())
    }

    /// The position's liquidation price moves when it's resized, funded or rescued, so the keeper
    /// may move the alarm, but only by `keeper_alarm_move_bps` per update and not more often than
    /// every 30 s. The owner can set any valid alarm, here or through `update_params`.
    pub fn update_alarm(ctx: Context<UpdateAlarm>, alarm_price_e8: u64) -> Result<()> {
        require!(alarm_price_e8 > 0, ReserveError::InvalidParams);
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let r = &mut ctx.accounts.reserve;
        let by_keeper = signer != r.owner;
        if by_keeper {
            require_keys_eq!(signer, r.params.keeper, ReserveError::NotOwnerOrKeeper);
            require!(
                now - r.last_alarm_update_ts >= KEEPER_ALARM_UPDATE_INTERVAL_SECS,
                ReserveError::AlarmMoveTooLarge
            );
            // Products of a u64 and at most 10_000 fit in u128, so no overflow check is needed.
            let old = r.params.alarm_price_e8 as u128;
            let new = alarm_price_e8 as u128;
            let diff = old.abs_diff(new);
            require!(
                diff * 10_000 <= old * r.params.keeper_alarm_move_bps as u128,
                ReserveError::AlarmMoveTooLarge
            );
        }
        let old = r.params.alarm_price_e8;
        r.params.alarm_price_e8 = alarm_price_e8;
        r.last_alarm_update_ts = now;
        emit!(AlarmUpdated {
            reserve: r.key(),
            by_keeper,
            old_alarm_price_e8: old,
            new_alarm_price_e8: alarm_price_e8
        });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(hl_recipient: [u8; 20])]
pub struct InitReserve<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Reserve::INIT_SPACE,
        seeds = [RESERVE_SEED, owner.key().as_ref(), hl_recipient.as_ref()],
        bump
    )]
    pub reserve: Account<'info, Reserve>,
    #[account(address = USDC_MINT)]
    pub mint: Account<'info, Mint>,
    #[account(
        init,
        payer = owner,
        associated_token::mint = mint,
        associated_token::authority = reserve
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub reserve: Account<'info, Reserve>,
    #[account(mut, associated_token::mint = reserve.mint, associated_token::authority = reserve)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = reserve.mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub reserve: Account<'info, Reserve>,
    #[account(mut, associated_token::mint = reserve.mint, associated_token::authority = reserve)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = reserve.mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub reserve: Account<'info, Reserve>,
}

#[derive(Accounts)]
pub struct UpdateAlarm<'info> {
    pub signer: Signer<'info>,
    #[account(mut)]
    pub reserve: Account<'info, Reserve>,
}
