//! Talos: a per-trader USDC reserve on Solana that tops up the owner's HyperCore perps balance over CCTP V2.
//! Instructions arrive feature by feature (see docs/prd/). Unaudited hackathon code.
use anchor_lang::prelude::*;
// Linked now so Cargo.lock keeps the prototype's anchor-spl tree; the vault instructions (F-01) use it.
use anchor_spl as _;

declare_id!("G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY");

#[program]
pub mod talos {}
