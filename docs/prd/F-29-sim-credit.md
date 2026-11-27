# F-29: The sandbox completes the rescue with a simulated credit

**Task:** F-29 in `tasks/01-implementation.md` · **Depends on:** F-28 (#30, #31) · **PR:** <filled at ship>

## What it is

On the devnet sandbox, once Circle's forward of the rescue to HyperCore is COMPLETE (read from Iris), the keeper
credits the simulated test position with the amount Circle delivered and moves its liquidation line. The terminal
then ends the rescue "Backup landed (simulated credit). Still in the trade." in about 10 seconds, with a link to
Circle's record of the real forward.

## Why the system needs it

Hyperliquid testnet drops CCTP credits (hyperliquid-dex/node#177, open since Oct 2026, no maintainer reply), so the
sandbox ended every rescue as "credit pending" after a 2 minute wait. The Solana rescue, Circle's burn and the
forward are real; only the last hop is broken on testnet. A mainnet deploy would cost about 1.35 SOL of rent, which
the founder ruled out. Users: judges pressing Crash.

## Scope

**In:** `sdk/src/cctp.ts` `forwardStatus()`; `keeper/src/rescue.ts` `simCredit` dep and `simulateCredit()`;
`keeper/src/sandbox.ts` `topUp()` and `SandboxConfig.marginUsdc` (default 10); `keeper/src/main.ts` wires it for a
sandbox position on testnet; `app/src/sandbox/state.ts` and `Terminal.tsx` show the credit as simulated; tests in
`keeper-sandbox.test.ts` and `sandbox-state.test.ts`; `docs/sandbox.md`.

**Out:** the mainnet path (unchanged: it waits for the real ledger credit); a mainnet sandbox.

## Done when

- [x] A COMPLETE forward gives `hl_credited` with `simulated`, `forwardTxHash`, `usdc` = amount less Circle's fee, and
      a `liqPx` further from the price; the ledger is not read.
- [x] A FAILED forward is an error with no credit.
- [x] `topUp` moves the line by usdc / coin held on both sides.
- [x] The terminal labels the credit simulated, links Circle's forward, and the next tick is not read as a reset.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- The credit and the margin it adds are simulated, and the screen says so. If Hyperliquid fixes testnet, the real
  credit would land too; the keeper would not wait for it.
