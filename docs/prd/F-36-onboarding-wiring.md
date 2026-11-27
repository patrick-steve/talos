# F-36: Onboarding wiring

**Task:** F-36 · **Depends on:** F-32, F-33 · **PR:** <#, filled at ship>

## What it is

Connects the `/app` onboarding (F-33) to the app's Solana wallet layer (F-32), so the page runs the whole flow:
connect Solana, connect Hyperliquid and approve, protect a position with one Solana transaction.

## Why the system needs it

F-33 and F-32 were built in parallel. F-33 talked to a stand-in (`app/src/onboard/solana-port.ts`) whose `protect`
refused, so nobody could get past step 1.

## Scope

**In:** the port re-exports F-32's `SolanaProvider`, `ConnectSolana`, `useTalosConfig`, `useProtect`, `previewAlarm`
and adds `useSolanaOwner` from wallet-adapter's `useWallet()`; the protect form warns when the position is already
inside the alarm zone (`previewAlarm(...).alarmCrossed`), because the keeper would send the backup at once.

**Out:** the dashboard page (next feature); following an EVM account switch without a reload.

## Plan

1. `app/src/onboard/solana-port.ts`: re-export F-32, add `useSolanaOwner`.
2. `app/src/onboard/Onboard.tsx`, `onboard.css`: the alarm-crossed warning.
3. `docs/prd/F-33-hl-onboarding.md`: the port line.

## Done when

- [ ] `app:build` bundles `app.html` with the wallet adapter and the SDK builders.
- [ ] In a browser, `/app` shows the Solana wallet button enabled and loads `/api/config`.
- [ ] One real run on devnet + Hyperliquid testnet: approve, protect, the keeper reports `watching` for the new reserve.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`; the browser run above.

## Risks and open questions

- Real-wallet signing (Phantom, MetaMask) is first exercised here.
