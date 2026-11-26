// Recipient preflight: can this HyperCore address receive a CCTP credit? Asked of mainnet even for testnet targets,
// because Circle's testnet forwarder only credits addresses that already exist on mainnet.

/** Info endpoint, `userRole`: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint */
export const HL_MAINNET_INFO = "https://api.hyperliquid.xyz/info";

export interface RecipientCheck {
  ok: boolean;
  role: string;
  note: string;
}

/**
 * Rules from https://developers.circle.com/cctp/concepts/cctp-on-hypercore ("Testnet recipient address
 * limitations"): on testnet the address must already exist on HyperCore mainnet, transfers to one without mainnet
 * state fail silently, and an existing one receives at most $1000 testnet USDC. On mainnet a new account is credited
 * in full and pays a 1 USDC activation fee on its first outbound action. Any failed, stalled (10 s) or odd answer
 * throws, never ok.
 */
export async function checkRecipient(
  hlUser: string,
  { testnet, fetch = globalThis.fetch }: { testnet: boolean; fetch?: typeof globalThis.fetch },
): Promise<RecipientCheck> {
  const res = await fetch(HL_MAINNET_INFO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "userRole", user: hlUser }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`userRole for ${hlUser}: HTTP ${res.status}`);
  const role: unknown = ((await res.json()) as { role?: unknown } | null)?.role;
  if (typeof role !== "string") throw new Error(`userRole for ${hlUser}: no role in the answer`);
  const missing = role === "missing";
  if (testnet)
    return missing
      ? { ok: false, role, note: "no Hyperliquid mainnet state: Circle's testnet credit would fail silently" }
      : { ok: true, role, note: "testnet credits are capped at $1000 per address" };
  return { ok: true, role, note: missing ? "new account: 1 USDC activation fee on its first outbound action" : "" };
}
