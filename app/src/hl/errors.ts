// Wallet, venue and keeper errors in plain words. Raw messages are long and technical (viem wraps the wallet's own
// error, the venue answers in its own words); the trader needs what happened and what to do next.
import { KeeperError, needsNewOffer } from "./signup.js";

/** EIP-1193 error codes (https://eips.ethereum.org/EIPS/eip-1193#provider-errors), and -32002, which MetaMask and
 *  others use for "a request of this kind is already open". */
const USER_REJECTED = 4001;
const UNAUTHORIZED = 4100;
const PENDING = -32002;

/** Every message and code along the error's cause chain (viem and @nktkas/hyperliquid both wrap). */
function chain(e: unknown): { codes: number[]; text: string } {
  const codes: number[] = [];
  const texts: string[] = [];
  for (let x: unknown = e, i = 0; x && i < 8; i++) {
    const o = x as { code?: unknown; message?: unknown; shortMessage?: unknown; cause?: unknown };
    if (typeof o.code === "number") codes.push(o.code);
    if (typeof o.message === "string") texts.push(o.message);
    if (typeof o.shortMessage === "string") texts.push(o.shortMessage);
    x = typeof x === "object" ? o.cause : undefined;
  }
  if (!texts.length) texts.push(String(e));
  return { codes, text: texts.join(" | ") };
}

export function plainError(e: unknown, venue: "testnet" | "mainnet" = "mainnet"): string {
  const { codes, text } = chain(e);
  if (codes.includes(USER_REJECTED) || /user (rejected|denied)|rejected the request|request rejected/i.test(text))
    return "You declined in your wallet. Nothing was signed.";
  if (codes.includes(UNAUTHORIZED))
    return "The wallet has not shared this account with Talos. Reload the page and connect again.";
  if (codes.includes(PENDING) || /already pending/i.test(text))
    return "Your wallet already has a request open. Open the wallet, finish or close it, then try again.";
  if (/chainid.*(must match|mismatch)|does not match the active chain/i.test(text))
    return "Your wallet changed network while signing. Try again without switching networks.";
  if (/extra agent already used/i.test(text))
    return "Talos is already approved on this account. Reload the page and connect again; no new signature is needed.";
  if (/must deposit before|does not exist/i.test(text))
    return `This address has no Hyperliquid ${venue} account yet. Deposit there first, or connect the wallet you trade with.`;
  if (e instanceof KeeperError) {
    if (e.status === 429) return "Too many tries. Wait a minute, then try again.";
    if (/not approved by/.test(e.message))
      return "The keeper can't see your approval on Hyperliquid yet. Wait a few seconds and check again.";
    if (needsNewOffer(e)) return "That approval can't be used any more. Approve the new Talos key shown above.";
    return `The keeper refused: ${e.message}.`;
  }
  if (e instanceof TypeError && /fetch|network|load failed/i.test(text))
    return "Can't reach Talos or Hyperliquid. Check your connection and try again.";
  return text.split(" | ")[0];
}
