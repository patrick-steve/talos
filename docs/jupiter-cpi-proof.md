# Jupiter Perps CPI proof

**Question:** can a program-owned account (a PDA) open a Jupiter Perps position and deposit collateral by calling
Jupiter Perps from inside another program (a CPI)?

**Answer: yes, for creating the position request.** Tested locally against the real mainnet Jupiter Perps program.
This is a roadmap proof, not a shipped feature: it backs the claim that a later Talos vault could open a Jupiter Perps
hedge on Solana without the program being turned away with error 6033 `CPINotAllowed`.

## Setup

- **Simulator:** [LiteSVM](https://github.com/LiteSVM/litesvm) 0.8.0 under Node 24, in WSL (LiteSVM has no Windows
  build, and Node 22.11 crashed inside its native module).
- **Real mainnet code and state:** Jupiter Perps `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` (last deployed at slot
  465,131,236), its on-chain IDL, the perpetuals and JLP pool accounts and the pool's six custodies, downloaded
  read-only by `sim/jupiter-cpi/fetch.ts`.
- **The program-owned vault:** a Squads v4 vault (`SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`, also the real
  mainnet binary). Squads executes a stored instruction with its vault PDA signing via `invoke_signed`, the same
  mechanism a Talos vault would use.

## Results

`npm run cpi-proof`, Nov 26, 2026 (`sim/jupiter-cpi/prove.ts`):

| Case                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------- | ------ |
| Control: a normal wallet calls `createIncreasePositionMarketRequest` directly (long SOL, $20, 0.05 SOL) | OK     |
| The Squads vault PDA makes the same call via CPI (Jupiter at `invoke [2]` under Squads)                 | OK     |
| The vault PDA adds collateral only (`sizeUsdDelta = 0`, 0.02 SOL) via CPI                               | OK     |
| Each CPI's `PositionRequest` records the vault PDA as owner; no `CPINotAllowed`/`6033`/`0x1791` in logs | OK     |

The script prints `3/3 OK` and exits 0; any failed case, wrong owner, vault case where Jupiter is not at `invoke [2]`, or
`CPINotAllowed` log line exits 1. So `CPINotAllowed` does not guard request creation; which instructions it guards, if
any, is untested.

## What this does not prove

1. **Keeper fulfilment.** Jupiter's off-chain keeper (closed source) still has to execute the request with
   `increasePosition4`. That instruction does not need the owner's signature, so nothing on-chain blocks it, but the
   keeper's own behaviour is unknown. Only a small mainnet test answers this.
2. **Topping up a filled position.** The collateral-only case deposits onto a position that has not been filled yet
   (size 0). A real rescue tops up a filled one.
3. **Simulator vs mainnet.** LiteSVM's runtime may differ slightly from mainnet's current feature set.
4. **Talos itself.** Squads stands in for the Talos vault program. The mechanism (PDA signing via `invoke_signed`) is
   the same, but Talos does not call Jupiter today.

## Rerun

From the repo root in WSL with Node 24: `npm run cpi-proof`. It installs the folder's own dependencies
(`sim/jupiter-cpi/package.json`: Anchor 0.29 for Jupiter's pre-0.30 IDL, and the Squads SDK, kept out of the root
tree), type-checks, downloads mainnet data into the git-ignored `sim/jupiter-cpi/data/` and runs the proof. Later runs
skip the download; `npx tsx sim/jupiter-cpi/fetch.ts --refresh` fetches current mainnet again. Set `SOLANA_RPC_URL`
to use your own RPC instead of the public one. It is not run in CI because it reads mainnet.

## Prior work

First done on Nov 25, 2026 (`analysis/jupiter-cpi-test`, outside this repo), then carried into the prototype
(`margin-reserve/sim/jupiter-cpi`), with the same programs, accounts, amounts and results. This version checks the results instead of only printing them.
