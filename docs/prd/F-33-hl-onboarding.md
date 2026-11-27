# F-33: Hyperliquid onboarding at /app

**Task:** F-33 in `tasks/01-implementation.md` · **Depends on:** F-31 (keeper sign-up routes); F-32 (Solana wallet
layer) for the last step · **PR:** <filled at ship>

## What it is

A page at `/app` that takes a trader from nothing to a protected position with two signatures. Step 1: connect the
Solana wallet that will own the reserve (no signature). Step 2: connect the EVM wallet they trade with on Hyperliquid
and sign one `approveAgent` for the agent the keeper names. Step 3: pick one of their open perps positions, enter a
backup in USDC, choose whether Talos may trim, and sign one Solana transaction. Then a confirmation with the reserve
and transaction on Solscan, and a link to the terminal.

## Why the system needs it

F-31 made the keeper able to sign up a stranger, but only through raw HTTP calls and a hand-signed approval. Without
this page nobody outside the team can be protected. Users: traders, and judges trying the product.

## Scope

**In:**

- `app/src/hl/`: EVM wallet discovery (EIP-6963, `window.ethereum` fallback) and connect (viem `WalletClient` over
  the wallet's EIP-1193 provider); `approveTalos` with `@nktkas/hyperliquid`'s `ExchangeClient`; `readPositions` via
  `InfoClient.clearinghouseState`; `signUp(hlUser, owner, deps)`: `/api/agent` → approve → `/api/register`; errors in
  plain words. Testnet or mainnet from `/api/config` `testnetHl`.
- `app/app.html` + `app/src/onboard/`: the page, a step bar (1 Solana, 2 Hyperliquid, 3 Protect), one primary action
  per step, the trim toggle (default on) passed as `shrink`.
- `app/src/onboard/solana-port.ts`: the only line to F-32's `app/src/solana/`, with a stand-in until it merges.
- Routing: a Caddy `/app` route, the Vercel rewrite, `build-web.sh` (the sandbox page is now `sandbox.html` there, so
  `app.html` is free), the vite input.

**Out (and where it goes instead):**

- The Solana wallet, the reserve transaction and the config hook's real implementation: F-32. The stand-in fetches
  `/config` itself, connects no wallet and refuses `protect`.
- A per-reserve dashboard: F-34. The confirmation links to the reserve on Solscan and to `/sandbox`.
- Revoking from the page: the trader revokes on Hyperliquid (API page), and the keeper notices (F-31).
- Following an account switch in the EVM wallet after connecting: reconnect by reloading.

## Design

- **The approval copy is fixed** (`app/src/onboard/copy.ts`, asserted by a test): "Talos uses this key only to add
  margin and trim. The key can trade on your account but can never withdraw. Expires in 180 days. Revoke any time."
  It says what Talos does with the key and what the key cannot do, never that the key is limited to margin and trims.
- **Chain id.** `ExchangeClient` is built without `signatureChainId`, so the library falls back to the wallet's own
  chain: `resolveSignatureChainId` in `@nktkas/hyperliquid/esm/api/exchange/_methods/_base/execute.js`
  (`return await getWalletChainId(leader);`), which for a viem JSON-RPC wallet is `adaptViemJsonRpc.getChainId`
  (`const id = await wallet.getChainId(); return \`0x${id.toString(16)}\`;`in`esm/signing/_abstractWallet.js`), and
the EIP-712 domain then uses `chainId: parseInt(action.signatureChainId)` (`esm/signing/_userSigned.js`). MetaMask
  refuses typed data whose domain chain is not the active one; Hyperliquid accepts any chain id on user-signed
  actions, so no network switch is asked for.
- **The offer is checked before signing**: an agent address of 40 hex, an expiry on the hour between 179 and 181
  days ahead, and the name exactly `Talos valid_until <validUntil>`. Otherwise the approval could outlive the copy's
  "180 days" (Hyperliquid reads the expiry from the name), or a keeper-chosen name could replace another agent the
  trader holds under that name. The page fetches the offer (no signature) as soon as both wallets are connected and
  shows the agent's short address and expiry date next to the copy, so the wallet prompt can be matched.
- **Each offer is signed once.** The page keeps a session (`app/src/onboard/flow.ts`): owner, address, the offer,
  signed, registered. After a signature only `/register` runs again: it retries itself 4 times with backoff (1.5, 3,
  6, 12 s) while the keeper says "not approved by" (the venue's list can lag the signature), and the button then
  reads "Check the approval again". A 429 or a network error keeps the signed offer too. Only an offer the keeper
  calls expired, out of range or approved without an expiry is dropped, so a new agent is named and signed. The
  `/register` answer must name the agent that was signed.
- **The owner is part of the sign-up.** Discovery watches only reserves owned by the owner the agent was approved
  for, so a session counts only while the same Solana owner (and EVM account) is connected; another owner sends the
  page back to the Hyperliquid step, and `fund()` refuses if the owner changed.
- **The backup amount** is `^\d+(\.\d{1,6})?$` (USDC has 6 decimals), at least 1 USDC; the reason shows under the
  disabled button.
- **Rows** (`app/src/hl/rows.ts`, pure): side from the sign of `szi`, size in USD from `positionValue`, mark as
  `positionValue / |szi|`, leverage and margin type, liquidation price. A row is protectable only when its coin is in
  `/config` `markets` (else "not supported yet") and the venue gives a liquidation price (a cross position the account
  can carry has none, so there is nothing to place the alarm against).
- **Discovery**: one entry per uuid or provider object (wallets answer every request event and some announce twice;
  rdns is not used, since two providers may share one). The listener stays on while the page is open, so a wallet
  that loads late still appears. Without any announcement, `window.ethereum` stands in after 400 ms, named by its
  flags (Rabby and Phantom also set `isMetaMask`). Only `data:image/` icons are drawn.
- **The port** (`solana-port.ts`) has F-32's names and shapes: `SolanaProvider`, `ConnectSolana`,
  `useTalosConfig(): { config: TalosConfig | null; error }`, `useProtect(): { protect(ProtectArgs), pending, error }`.
  F-32 has no owner hook, so the port adds `useSolanaOwner` (the connected owner's base58 key, which `/api/agent`
  binds the agent to), implemented at merge with wallet-adapter's `useWallet().publicKey`. The onboarding does not
  use `useReserves` or `useOwnerActions`. The stand-in's button says "Coming soon: Solana wallet connect."
- Look: the terminal's (`.tm` from `sandbox/terminal.css`) plus `onboard.css`; the primary button is `#2a5ff0` (white
  on it 5.3:1).

## Plan

1. `app/package.json`: `viem`, `@nktkas/hyperliquid` (the root's ranges).
2. `app/src/hl/{discover,rows,signup,errors,venue,index}.ts`: the parts above, pure ones apart from `venue.ts`.
3. `app/src/onboard/{copy.ts,flow.ts,solana-port.ts,Onboard.tsx,onboard.css,main.tsx}`, `app/app.html`, `app/vite.config.ts`.
4. `deploy/Caddyfile.template`, `deploy/vercel.json`, `scripts/build-web.sh`, `docs/deploy.md`, `docs/README.md`.
5. `tests/unit/onboard-hl.test.ts`, `tests/fixtures/onboard/clearinghouse-state.json`, a route test in
   `tests/unit/deploy.test.ts`.

## Done when

- [x] Rows from a clearinghouseState fixture: side, leverage, size, liq price, mark, supported flag
      (`onboard-hl.test.ts` rows tests).
- [x] Sign-up runs `/agent` → approve → `/register` with the same expiry; a keeper error, a refused signature and an
      approval the keeper can't see are surfaced in plain words and stop the sequence (sign-up tests).
- [x] An offer whose name is not exactly Talos's, or whose expiry is not on the hour 179-181 days ahead, is refused
      before signing.
- [x] A failed `/register` is retried alone (backoff on "not approved by"), never re-signed unless the keeper calls
      the offer expired or out of range; a `/register` for another agent is refused (sign-up tests).
- [x] A session counts only for its owner and address; the amount parser (flow tests).
- [x] EIP-6963 answers are deduped by uuid or provider, late wallets appear, `window.ethereum` is the fallback, only
      `data:image/` icons are drawn (discovery tests).
- [x] The approval copy is the agreed text (copy test).
- [x] `/app` serves `app.html` on Caddy and Vercel, and vite builds it (`deploy.test.ts`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`. No program change, so no `test:program` or `lint:rust`.

## Risks and open questions

- `useSolanaOwner` is not in F-32; the port implements it at merge.
- An EVM wallet with no Hyperliquid account on the keeper's venue gets "no Hyperliquid testnet account yet" from the
  approval; a trader who trades on mainnet against a testnet keeper sees no positions. Both say which venue.
- The Phantom EVM provider and Rabby were not tried with a real signature here (no signing in this feature's checks).
