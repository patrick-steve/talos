// The onboarding's state rules, pure: which step the page is on, when a sign-up still counts, and the backup amount.
import type { AgentOffer } from "../hl/index.js";

/** One sign-up: an offer for one (Solana owner, Hyperliquid address) pair, whether the trader signed it, and whether
 *  the keeper registered it. The signed offer is kept so a failed /register is retried without a new signature. */
export interface Session {
  owner: string;
  hlUser: string;
  offer: AgentOffer;
  signed: boolean;
  registered: boolean;
}

/** The session, if it still belongs to the connected wallets. The keeper watches only reserves owned by the owner the
 *  agent was approved for, so a session for another owner (the Solana wallet changed) no longer counts. */
export function sessionFor(s: Session | null, owner: string | null, hlUser: string | null): Session | null {
  return s && owner && hlUser && s.owner === owner && s.hlUser.toLowerCase() === hlUser.toLowerCase() ? s : null;
}

/** 0 Solana, 1 Hyperliquid, 2 Protect, 3 done. */
export function stepOf(owner: string | null, s: Session | null, done: boolean): 0 | 1 | 2 | 3 {
  if (!owner) return 0;
  if (!s || s.owner !== owner || !s.registered) return 1;
  return done ? 3 : 2;
}

/** What the Hyperliquid step's button does next. */
export const nextAction = (s: Session | null): "offer" | "sign" | "register" =>
  !s ? "offer" : !s.signed ? "sign" : "register";

// USDC has 6 decimals (Circle: https://developers.circle.com/stablecoins/usdc-contract-addresses).
const AMOUNT = /^\d+(\.\d{1,6})?$/;

export type Amount = { ok: true; usdc: number } | { ok: false; why: string };

/** The backup as typed: plain digits, at most 6 decimals, at least `min` USDC. */
export function parseAmount(s: string, min: number): Amount {
  const t = s.trim();
  if (t === "") return { ok: false, why: "Enter a backup amount." };
  if (!AMOUNT.test(t)) return { ok: false, why: "Use digits and a dot, at most 6 decimals (for example 100 or 25.5)." };
  const usdc = Number(t);
  if (usdc < min) return { ok: false, why: `At least ${min} USDC.` };
  return { ok: true, usdc };
}
