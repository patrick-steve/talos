# F-39: The app sends its own Solana transactions

**Task:** live-run fix after F-36/F-37 · **Depends on:** F-32 · **PR:** <filled at ship>

## What it is

The app asks the Solana wallet only to sign. It then sends the signed transaction through its own RPC, the one already
checked to be on the keeper's cluster, and waits for it there. An expired transaction gets a plain message.

## Why the system needs it

Found in the first live run on run-talos.vercel.app (Nov 28): "Fund the backup on Solana" failed twice with
`Signature … has expired: block height exceeded`, and neither signature ever reached devnet. wallet-adapter's
`sendTransaction` lets the wallet broadcast on its own network, and Phantom defaults to mainnet, so a devnet
transaction went to mainnet, was dropped there, and the app waited on devnet until the blockhash expired. Every judge
with a default Phantom would hit this on the protect step, and the same path backs withdraw and pause on the dashboard.

## Scope

**In:** `send()` in `app/src/solana/chain.ts` signs with `signTransaction` and sends with `sendRawTransaction`
(preflight at `confirmed`); `useSigner` passes `signTransaction` and refuses a wallet without it; `explainError` turns
"block height exceeded" or "blockhash not found" into "The transaction expired before it landed; nothing moved. Try
again."

**Out:** retrying an expired transaction automatically (it needs a fresh signature, so the user clicks again); the
SDK's integrator docs (`docs/sdk.md`), where the integrator's own wallet sends.

## Plan

1. `app/src/solana/chain.ts`: `Signer.signTransaction`, `Rpc` gains `sendRawTransaction`, `send()` signs then sends.
2. `app/src/solana/hooks.ts`: `useSigner` hands over `signTransaction`.
3. `app/src/solana/params.ts`: the expiry message.
4. Tests in `tests/unit/app-solana-chain.test.ts` and `tests/unit/app-solana.test.ts`.

## Done when

- [x] The wallet only signs, and the app's RPC sends at `confirmed` preflight (`app-solana-chain.test.ts`).
- [x] An expired signature reads as "expired before it landed; nothing moved" (`app-solana.test.ts`).
- [ ] Protect lands on devnet from a Phantom left on mainnet (live run after deploy).

## Checks that gate the PR

`typecheck`, `test:unit` (384 pass), app lint and build.

## Risks and open questions

- A wallet on another network may warn while simulating the transaction it signs; Testnet Mode in Phantom removes it.
