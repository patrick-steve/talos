# F-42: Try it in 60 seconds

**Task:** B-28 in tasks/01-implementation.md · **Depends on:** F-28, F-34, F-37 · **PR:** <#, filled at ship>

## What it is

A four-step walkthrough at the top of /sandbox for anyone without a wallet set up: **Connect** (a demo wallet,
labelled simulated), **Protect** (the test position, its liquidation, the alarm and the backup read live from the
keeper; the signature is labelled simulated), **Crash** (the real devnet rescue the terminal already runs), and
**Dashboard** (that rescue shown the way /dashboard shows it: alarm, sent, Solana, Circle, credited or trimmed). The
README opens with the problem, what is live, and the same 60-second path.

It also fixes the terminal's feed: since F-34 the keeper watches real reserves next to the sandbox one, and /sandbox
streamed all of them, so the chart zigzagged between two positions and the backup card showed the wrong reserve.

## Why the system needs it

Protecting a real position takes devnet USDC (the faucet is closed), a Hyperliquid testnet position from an address
with mainnet history and a $10 minimum order. A judge gets none of that in a minute. The walkthrough shows the same
connect → protect → crash → dashboard loop with only the parts that need a wallet simulated, and says which ones.

## Scope

**In:**

- `app/src/sandbox/walk.ts`: the step logic (pure). `app/src/sandbox/Tour.tsx`: the card. `Terminal.tsx`: mounts it;
  the tour's Crash resets first, so the moment it shows is this crash's own.
- `app/src/sandbox/state.ts` `sandboxReserve` + `keeper.ts`: stream `/events?reserve=<the sandbox reserve>`, which
  `/health` names (`sandbox: true`); the unfiltered stream if /health fails.
- `README.md`: problem first, what is live with links, "Try it in 60 seconds", the full own-wallet flow.

**Out (and where it goes instead):**

- A real reserve per judge (sponsored devnet USDC, keeper picking up new sandbox reserves): not needed for the path.
- Funding the sandbox reserve: an owner action (`npm run reserve -- deposit`), not code.

## Design

Connect and protect change only local state; nothing is signed or sent. Crash is `POST /reset` then `POST /crash`.
The crash step counts once the terminal's moment opens after the tour's own press; the dashboard step once that moment
ends (credited, refused, cut or failed). Each step needs the ones before it.

## Plan

1. `app/src/sandbox/walk.ts`, `Tour.tsx`, `terminal.css`: the walkthrough.
2. `app/src/sandbox/state.ts`, `keeper.ts`: the filtered stream.
3. `tests/unit/sandbox-tour.test.ts`: step order, someone else's crash doesn't count, the /health pick.
4. `README.md`: the opening and the 60-second path.

## Done when

- [x] The steps advance only in order and each simulated step says so (`sandbox-tour.test.ts`).
- [x] /sandbox shows only the sandbox reserve while the keeper also watches a real one (checked live: liquidation
      $60, backup 11.43 USDC, no zigzag).
- [ ] Step 4 seen live after a real Crash (needs devnet USDC in the sandbox reserve; one press sends up to 10).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- The sandbox reserve is shared: one judge's crash spends the hour's cap for the next, who then sees the 25% trim
  instead of a rescue. The README says so.
