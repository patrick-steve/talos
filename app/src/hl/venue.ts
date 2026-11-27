// The trader's EVM wallet and Hyperliquid: connect over the wallet's EIP-1193 provider, approve Talos's agent with
// it, and read the open positions. Testnet or mainnet comes from the keeper's /config `testnetHl`.
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import {
  createWalletClient,
  custom,
  getAddress,
  type Account,
  type Chain,
  type Transport,
  type WalletClient,
} from "viem";
import { withConnectTimeout } from "../connect-timeout.js";
import type { Eip1193 } from "./discover.js";
import { positionRows, type PositionRow } from "./rows.js";
import { listsAgent, type AgentOffer } from "./signup.js";

export type EvmWallet = WalletClient<Transport, Chain | undefined, Account>;

/** Asks the wallet for its account (the wallet's own prompt) and wraps the provider in a viem WalletClient. A wallet
 *  that never answers fails after CONNECT_TIMEOUT_MS, so the page can offer a retry instead of waiting forever. */
export async function connectEvm(provider: Eip1193): Promise<{ wallet: EvmWallet; address: `0x${string}` }> {
  const accounts = (await withConnectTimeout(provider.request({ method: "eth_requestAccounts" }))) as
    string[] | undefined;
  if (!accounts?.length) throw new Error("The wallet shared no account. Unlock it and try again.");
  const address = getAddress(accounts[0]);
  // A JSON-RPC account: viem sends eth_signTypedData_v4 to the wallet, which signs with the trader's key.
  const wallet = createWalletClient({ account: address, transport: custom(provider) });
  return { wallet, address };
}

/** One approveAgent signed by the trader's wallet. No signatureChainId is set on the client, so the library signs
 *  for the wallet's current chain (it calls wallet.getChainId(); see the PRD): wallets refuse typed data whose
 *  domain chainId is not the active chain, and Hyperliquid accepts any chain id for user-signed actions. */
export async function approveTalos(
  wallet: EvmWallet,
  offer: Pick<AgentOffer, "agentAddress" | "agentName">,
  testnet: boolean,
): Promise<void> {
  const ex = new ExchangeClient({ transport: new HttpTransport({ isTestnet: testnet }), wallet });
  await ex.approveAgent({ agentAddress: offer.agentAddress, agentName: offer.agentName });
}

/** Whether `hlUser` has already approved this agent on Hyperliquid (and it has not expired). */
export async function approvedAlready(hlUser: `0x${string}`, agentAddress: string, testnet: boolean): Promise<boolean> {
  const info = new InfoClient({ transport: new HttpTransport({ isTestnet: testnet }) });
  return listsAgent(await info.extraAgents({ user: hlUser }), agentAddress, Date.now());
}

/** The address's open perps positions as rows, with `markets` (from /config) marking which are protectable. */
export async function readPositions(
  hlUser: `0x${string}`,
  testnet: boolean,
  markets: readonly string[],
): Promise<PositionRow[]> {
  const info = new InfoClient({ transport: new HttpTransport({ isTestnet: testnet }) });
  return positionRows(await info.clearinghouseState({ user: hlUser }), markets);
}
