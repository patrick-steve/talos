// The Hyperliquid side of the app: EVM wallet discovery and connect, the agent approval, positions, sign-up, and the
// sweep back to Solana.
export { addDiscovered, safeIcon, watchWallets, type Discovered, type Eip1193, type WalletInfo } from "./discover.js";
export { plainError } from "./errors.js";
export { positionRows, type PositionRow } from "./rows.js";
export {
  getConfig,
  KeeperError,
  needsNewOffer,
  register,
  requestOffer,
  signUp,
  type AgentOffer,
  type Registered,
  type SignUpStep,
  type TalosConfig,
} from "./signup.js";
export { approveTalos, approvedAlready, connectEvm, readPositions, type EvmWallet } from "./venue.js";
export { sweepToSolana, withdrawable } from "./sweep.js";
