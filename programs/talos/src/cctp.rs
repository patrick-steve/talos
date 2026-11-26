//! CPI into Circle's TokenMessengerMinterV2 `deposit_for_burn_with_hook`.
//! Account order and discriminator from Circle's IDL; the same bytes as sdk/src/cctp.ts (docs/cctp.md),
//! which was checked byte for byte against real mainnet transfers.
//! The hook and both recipients are built here from constants and the reserve's stored
//! `hl_recipient`, so the keeper has no say in where the money goes.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::constants::*;

/// sha256("global:deposit_for_burn_with_hook")[..8]: https://github.com/circlefin/solana-cctp-contracts
pub const DEPOSIT_FOR_BURN_WITH_HOOK_DISC: [u8; 8] = [111, 245, 62, 131, 204, 108, 223, 155];

/// "cctp-forward" padded to 24 | version 0 | length 24 | recipient[20] | destinationDex (u32 BE).
pub fn hypercore_hook(recipient: &[u8; 20]) -> [u8; 56] {
    let mut h = [0u8; 56];
    h[..12].copy_from_slice(b"cctp-forward");
    h[28..32].copy_from_slice(&24u32.to_be_bytes());
    h[32..52].copy_from_slice(recipient);
    h[52..56].copy_from_slice(&PERPS_DEX.to_be_bytes());
    h
}

pub fn evm_to_bytes32(addr: &[u8; 20]) -> [u8; 32] {
    let mut b = [0u8; 32];
    b[12..].copy_from_slice(addr);
    b
}

pub fn instruction_data(amount: u64, max_fee: u64, recipient: &[u8; 20]) -> Vec<u8> {
    let hook = hypercore_hook(recipient);
    let fwd = evm_to_bytes32(&CCTP_FORWARDER);
    let mut d = Vec::with_capacity(8 + 8 + 4 + 32 + 32 + 8 + 4 + 4 + hook.len());
    d.extend_from_slice(&DEPOSIT_FOR_BURN_WITH_HOOK_DISC);
    d.extend_from_slice(&amount.to_le_bytes());
    d.extend_from_slice(&HYPEREVM_DOMAIN.to_le_bytes());
    d.extend_from_slice(&fwd); // mint_recipient
    d.extend_from_slice(&fwd); // destination_caller
    d.extend_from_slice(&max_fee.to_le_bytes());
    d.extend_from_slice(&FAST_FINALITY.to_le_bytes());
    d.extend_from_slice(&(hook.len() as u32).to_le_bytes());
    d.extend_from_slice(&hook);
    d
}

pub struct BurnAccounts<'a, 'info> {
    pub owner: &'a AccountInfo<'info>, // the reserve PDA (signs via seeds)
    pub event_rent_payer: &'a AccountInfo<'info>,
    pub sender_authority_pda: &'a AccountInfo<'info>,
    pub burn_token_account: &'a AccountInfo<'info>,
    pub denylist_account: &'a AccountInfo<'info>,
    pub message_transmitter: &'a AccountInfo<'info>,
    pub token_messenger: &'a AccountInfo<'info>,
    pub remote_token_messenger: &'a AccountInfo<'info>,
    pub token_minter: &'a AccountInfo<'info>,
    pub local_token: &'a AccountInfo<'info>,
    pub burn_token_mint: &'a AccountInfo<'info>,
    pub message_sent_event_data: &'a AccountInfo<'info>,
    pub message_transmitter_program: &'a AccountInfo<'info>,
    pub token_messenger_minter_program: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
}

pub fn deposit_for_burn_with_hook(
    a: BurnAccounts,
    amount: u64,
    max_fee: u64,
    recipient: &[u8; 20],
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let metas = vec![
        AccountMeta::new_readonly(a.owner.key(), true),
        AccountMeta::new(a.event_rent_payer.key(), true),
        AccountMeta::new_readonly(a.sender_authority_pda.key(), false),
        AccountMeta::new(a.burn_token_account.key(), false),
        AccountMeta::new_readonly(a.denylist_account.key(), false),
        AccountMeta::new(a.message_transmitter.key(), false),
        AccountMeta::new_readonly(a.token_messenger.key(), false),
        AccountMeta::new_readonly(a.remote_token_messenger.key(), false),
        AccountMeta::new_readonly(a.token_minter.key(), false),
        AccountMeta::new(a.local_token.key(), false),
        AccountMeta::new(a.burn_token_mint.key(), false),
        AccountMeta::new(a.message_sent_event_data.key(), true),
        AccountMeta::new_readonly(a.message_transmitter_program.key(), false),
        AccountMeta::new_readonly(a.token_messenger_minter_program.key(), false),
        AccountMeta::new_readonly(a.token_program.key(), false),
        AccountMeta::new_readonly(a.system_program.key(), false),
        AccountMeta::new_readonly(a.event_authority.key(), false),
        AccountMeta::new_readonly(a.token_messenger_minter_program.key(), false),
    ];
    let ix = Instruction {
        program_id: TOKEN_MESSENGER_MINTER_V2,
        accounts: metas,
        data: instruction_data(amount, max_fee, recipient),
    };
    let infos = [
        a.owner.clone(),
        a.event_rent_payer.clone(),
        a.sender_authority_pda.clone(),
        a.burn_token_account.clone(),
        a.denylist_account.clone(),
        a.message_transmitter.clone(),
        a.token_messenger.clone(),
        a.remote_token_messenger.clone(),
        a.token_minter.clone(),
        a.local_token.clone(),
        a.burn_token_mint.clone(),
        a.message_sent_event_data.clone(),
        a.message_transmitter_program.clone(),
        a.token_messenger_minter_program.clone(),
        a.token_program.clone(),
        a.system_program.clone(),
        a.event_authority.clone(),
    ];
    invoke_signed(&ix, &infos, signer_seeds)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_layout() {
        let r = [0xaeu8; 20];
        let h = hypercore_hook(&r);
        assert_eq!(&h[..12], b"cctp-forward");
        assert_eq!(&h[12..28], &[0u8; 16]);
        assert_eq!(&h[28..32], &[0, 0, 0, 24]);
        assert_eq!(&h[32..52], &r);
        assert_eq!(&h[52..56], &[0, 0, 0, 0]);
    }

    #[test]
    fn data_length() {
        assert_eq!(
            instruction_data(1, 2, &[1u8; 20]).len(),
            8 + 8 + 4 + 32 + 32 + 8 + 4 + 4 + 56
        );
    }
}
