# F-40: No second agent signature after a reload

**Task:** live-run fix after F-39 · **Depends on:** F-33, F-36 · **PR:** <filled at ship>

## What it is

Before asking the trader's EVM wallet to approve Talos's agent, `/app` asks Hyperliquid whether that agent is already
approved for the address and unexpired. If it is, the page skips the signature and goes straight to `/register`.

## Why the system needs it

Found in the live run (Nov 28): after a reload the page forgets the signature, the keeper offers the same agent (one
per address, owner and hour), and Hyperliquid refuses to approve it again with "Extra agent already used". The trader
is stuck on the Hyperliquid step. Anyone who reloads `/app` mid-flow hits it.

## Scope

**In:** `listsAgent` (pure) in `app/src/hl/signup.ts`; `approvedAlready` over `extraAgents` in `app/src/hl/venue.ts`;
the check in `Onboard.tsx`'s approve; a plain message for "Extra agent already used" in `app/src/hl/errors.ts`.

**Out:** keeping the session across reloads (not needed once the venue is the record).

## Plan

1. `app/src/hl/signup.ts`, `venue.ts`, `index.ts`: `listsAgent`, `approvedAlready`.
2. `app/src/onboard/Onboard.tsx`: skip `approveTalos` when already approved.
3. `app/src/hl/errors.ts`: the plain message.
4. `tests/unit/onboard-hl.test.ts`.

## Done when

- [x] A listed, unexpired agent counts; expired, no-expiry or another address does not; the refusal reads plainly
      (`onboard-hl.test.ts`).
- [ ] After a reload, the Hyperliquid step completes without a signature (live run).

## Checks that gate the PR

`typecheck`, `test:unit` (385 pass), app lint and build.

## Risks and open questions

- Skipping the signature trusts Hyperliquid's list only to avoid a prompt; the keeper's `/register` still checks the
  approval itself before storing anything.
