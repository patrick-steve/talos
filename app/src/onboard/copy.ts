// Words the onboarding must say exactly. The approval copy is an honesty rule: the agent key can trade, so the copy
// says what Talos does with it and what the key cannot do, never that the key is limited to margin and trims.
export const APPROVAL_COPY =
  "Talos uses this key only to add margin and trim. The key can trade on your account but can never withdraw. Expires in 180 days. Revoke any time.";

export const STEPS = ["Solana", "Hyperliquid", "Protect"] as const;

export const SIGN_UP_PROGRESS = {
  agent: "Asking the keeper for your Talos key…",
  approve: "Approve in your wallet…",
  register: "Checking your approval on Hyperliquid…",
} as const;

/** The smallest backup the keeper sends: under 1 USDC it refuses the rescue (docs/keeper.md, refused_cap). */
export const MIN_BACKUP_USDC = 1;
