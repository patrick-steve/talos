//! Talos: a per-trader USDC reserve on Solana that tops up the owner's HyperCore perps balance over CCTP V2.
//! When the position nears liquidation the keeper calls `rescue`, which checks a fresh Pyth price against the
//! owner's alarm and burns USDC over CCTP V2 (fast) to the owner's own HyperCore perps balance.
//!
//! Rules enforced here (the keeper can only trigger, never redirect):
//! - The HyperCore recipient and the Pyth feed are fixed at init and part of the reserve's address (one reserve
//!   per owner, recipient and market); the recipient is the only destination the program can build.
//! - Rescues need a fully verified, fresh Pyth price that has crossed the alarm, within the owner's
//!   per-rescue, hourly, cooldown and maxFee caps.
//! - Owner-chosen parameters are checked against hard bounds on every write.
//! - The keeper may only nudge the alarm, by a bounded step at most every 30 s.
//! - No admin: the owner can always withdraw, even while paused. Nobody else can move funds.
//!
//! Unaudited hackathon code.
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod cctp;
pub mod constants;
pub mod errors;
pub mod pyth;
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
        let now = Clock::get()?.unix_timestamp;
        r.last_alarm_update_ts = now;
        r.rescue_count = 0;
        r.total_rescued = 0;
        r.reanchor(now);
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
            r.params.pyth_feed_id.as_ref(),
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
        // The feed id is part of the reserve's address, so changing it would orphan the PDA's signer seeds.
        require!(
            params.pyth_feed_id == r.params.pyth_feed_id,
            ReserveError::FeedIdImmutable
        );
        let old = r.params.alarm_price_e8;
        r.params = params;
        let now = Clock::get()?.unix_timestamp;
        r.last_alarm_update_ts = now;
        // Only a new alarm re-anchors, so an unrelated params write doesn't hand a stolen keeper a fresh band.
        if old != params.alarm_price_e8 {
            r.reanchor(now);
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
    /// may move the alarm, but at most every 30 s and only within `keeper_alarm_move_bps` of the anchor: the
    /// alarm at the start of its current one-hour window, so chained steps can't add up. The owner can set any
    /// valid alarm, here or through `update_params`, and doing so re-anchors.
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
            if now - r.alarm_window_start >= ALARM_WINDOW_SECS {
                r.reanchor(now);
            }
            // Products of a u64 and at most 10_000 fit in u128, so no overflow check is needed.
            let anchor = r.alarm_anchor_e8 as u128;
            let new = alarm_price_e8 as u128;
            require!(
                anchor.abs_diff(new) * 10_000 <= anchor * r.params.keeper_alarm_move_bps as u128,
                ReserveError::AlarmMoveTooLarge
            );
        }
        let old = r.params.alarm_price_e8;
        r.params.alarm_price_e8 = alarm_price_e8;
        r.last_alarm_update_ts = now;
        if !by_keeper {
            r.reanchor(now);
        }
        emit!(AlarmUpdated {
            reserve: r.key(),
            by_keeper,
            old_alarm_price_e8: old,
            new_alarm_price_e8: alarm_price_e8
        });
        Ok(())
    }

    /// Judge sandbox: the owner or keeper sets a mock price for their own reserve. Errors with `SandboxOnly`
    /// unless the program was built with the devnet-only `sandbox` feature.
    pub fn sandbox_set_price(ctx: Context<SandboxSetPrice>, price_e8: u64) -> Result<()> {
        require!(cfg!(feature = "sandbox"), ReserveError::SandboxOnly);
        require!(price_e8 > 0, ReserveError::InvalidPrice);
        let r = &ctx.accounts.reserve;
        let s = ctx.accounts.signer.key();
        require!(
            s == r.owner || s == r.params.keeper,
            ReserveError::NotOwnerOrKeeper
        );
        let m = &mut ctx.accounts.mock_price;
        m.reserve = r.key();
        m.price_e8 = price_e8;
        m.publish_time = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Keeper only. Sends `amount` USDC to the owner's HyperCore perps balance via CCTP V2 fast.
    pub fn rescue(ctx: Context<Rescue>, amount: u64, max_fee: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let reserve_key = ctx.accounts.reserve.key();
        let r = &mut ctx.accounts.reserve;
        let p = r.params;

        require!(!r.paused, ReserveError::Paused);
        require_keys_eq!(ctx.accounts.keeper.key(), p.keeper, ReserveError::NotKeeper);
        require!(amount > 0, ReserveError::ZeroAmount);
        require!(amount <= p.max_per_rescue, ReserveError::OverRescueCap);
        require!(
            ctx.accounts.vault.amount >= amount,
            ReserveError::InsufficientReserve
        );
        require!(
            max_fee <= p.max_fee_cap && max_fee < amount,
            ReserveError::FeeTooHigh
        );
        require!(
            (max_fee as u128) * 10_000 <= (amount as u128) * MAX_FEE_BPS_OF_AMOUNT as u128,
            ReserveError::FeeOverAmountShare
        );
        require!(
            r.last_rescue_ts == 0 || now - r.last_rescue_ts >= p.cooldown_secs as i64,
            ReserveError::Cooldown
        );

        if now - r.window_start >= RESCUE_WINDOW_SECS {
            r.window_start = now;
            r.window_spent = 0;
        }
        let spent = r
            .window_spent
            .checked_add(amount)
            .and_then(|s| s.checked_add(max_fee))
            .ok_or(ReserveError::Overflow)?;
        require!(spent <= p.max_per_hour, ReserveError::OverHourlyCap);

        let (price_e8, publish_time) =
            read_rescue_price(&ctx.accounts.price_update, &reserve_key, &p.pyth_feed_id)?;
        require!(
            publish_time >= now - p.max_price_age_secs as i64,
            ReserveError::StalePrice
        );
        require!(
            pyth::alarm_crossed(p.side, price_e8, p.alarm_price_e8, p.price_tolerance_bps),
            ReserveError::AlarmNotCrossed
        );

        r.window_spent = spent;
        r.last_rescue_ts = now;
        r.rescue_count = r
            .rescue_count
            .checked_add(1)
            .ok_or(ReserveError::Overflow)?;
        r.total_rescued = r
            .total_rescued
            .checked_add(amount)
            .ok_or(ReserveError::Overflow)?;

        let owner = r.owner;
        let recipient = r.hl_recipient;
        let bump = r.bump;
        let feed_id = r.params.pyth_feed_id;
        let rescue_count = r.rescue_count;
        let seeds: &[&[u8]] = &[
            RESERVE_SEED,
            owner.as_ref(),
            recipient.as_ref(),
            feed_id.as_ref(),
            &[bump],
        ];

        let a = &ctx.accounts;
        cctp::deposit_for_burn_with_hook(
            cctp::BurnAccounts {
                owner: &a.reserve.to_account_info(),
                event_rent_payer: &a.keeper.to_account_info(),
                sender_authority_pda: &a.sender_authority_pda,
                burn_token_account: &a.vault.to_account_info(),
                denylist_account: &a.denylist_account,
                message_transmitter: &a.message_transmitter,
                token_messenger: &a.token_messenger,
                remote_token_messenger: &a.remote_token_messenger,
                token_minter: &a.token_minter,
                local_token: &a.local_token,
                burn_token_mint: &a.mint.to_account_info(),
                message_sent_event_data: &a.message_sent_event_data.to_account_info(),
                message_transmitter_program: &a.message_transmitter_program,
                token_messenger_minter_program: &a.token_messenger_minter_program,
                token_program: &a.token_program.to_account_info(),
                system_program: &a.system_program.to_account_info(),
                event_authority: &a.cctp_event_authority,
            },
            amount,
            max_fee,
            &recipient,
            &[seeds],
        )?;

        emit!(RescueSent {
            reserve: reserve_key,
            owner,
            hl_recipient: recipient,
            amount,
            max_fee,
            pyth_price_e8: price_e8,
            pyth_publish_time: publish_time,
            alarm_price_e8: p.alarm_price_e8,
            rescue_count,
        });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(hl_recipient: [u8; 20], params: ReserveParams)]
pub struct InitReserve<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Reserve::INIT_SPACE,
        seeds = [RESERVE_SEED, owner.key().as_ref(), hl_recipient.as_ref(), params.pyth_feed_id.as_ref()],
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

/// Rescue price as (USD e8, publish time): a fully verified Pyth update for the reserve's feed, or (sandbox build
/// only) this reserve's MockPrice. Without the feature a program-owned account fails Pyth's owner check.
fn read_rescue_price(
    acc: &AccountInfo,
    reserve: &Pubkey,
    feed_id: &[u8; 32],
) -> Result<(u64, i64)> {
    #[cfg(feature = "sandbox")]
    if acc.owner == &crate::ID {
        let m = MockPrice::try_deserialize(&mut &acc.data.borrow()[..])?;
        require_keys_eq!(m.reserve, *reserve, ReserveError::InvalidPriceAccount);
        return Ok((m.price_e8, m.publish_time));
    }
    let _ = reserve;
    let px = pyth::read_price_update(acc)?;
    require!(px.feed_id == *feed_id, ReserveError::WrongPriceFeed);
    Ok((pyth::to_e8(px.price, px.exponent)?, px.publish_time))
}

#[derive(Accounts)]
pub struct SandboxSetPrice<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    pub reserve: Account<'info, Reserve>,
    #[account(
        init_if_needed, payer = signer, space = 8 + MockPrice::INIT_SPACE,
        seeds = [MOCK_PRICE_SEED, reserve.key().as_ref()], bump,
    )]
    pub mock_price: Account<'info, MockPrice>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Rescue<'info> {
    /// Must equal reserve.params.keeper (checked in the handler). Pays the CCTP event rent.
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(mut)]
    pub reserve: Account<'info, Reserve>,
    #[account(mut, associated_token::mint = reserve.mint, associated_token::authority = reserve)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, address = reserve.mint)]
    pub mint: Account<'info, Mint>,
    /// CHECK: owner, discriminator, verification level and feed id are checked in pyth.rs (or, sandbox build
    /// only, a MockPrice bound to this reserve: read_rescue_price).
    pub price_update: UncheckedAccount<'info>,
    /// Fresh keypair; CCTP stores the outgoing message here.
    #[account(mut)]
    pub message_sent_event_data: Signer<'info>,

    // Circle's accounts. CCTP validates its own PDAs; we pin the two program ids.
    /// CHECK: validated by CCTP.
    pub sender_authority_pda: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP (seeds = ["denylist_account", reserve]).
    pub denylist_account: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP.
    #[account(mut)]
    pub message_transmitter: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP.
    pub token_messenger: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP (destination domain must match).
    pub remote_token_messenger: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP.
    pub token_minter: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP.
    #[account(mut)]
    pub local_token: UncheckedAccount<'info>,
    /// CHECK: validated by CCTP.
    pub cctp_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to Circle's program id.
    #[account(address = MESSAGE_TRANSMITTER_V2 @ ReserveError::WrongProgram)]
    pub message_transmitter_program: UncheckedAccount<'info>,
    /// CHECK: pinned to Circle's program id.
    #[account(address = TOKEN_MESSENGER_MINTER_V2 @ ReserveError::WrongProgram)]
    pub token_messenger_minter_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}
