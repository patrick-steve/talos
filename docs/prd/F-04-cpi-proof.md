# F-04: Jupiter Perps CPI proof as one command

**Task:** F-04 (B-42) in `tasks/01-implementation.md` · **Depends on:** F-00 · **PR:** <#, filled at ship>

## What it is

`npm run cpi-proof` downloads the real Jupiter Perps program and its pool state from mainnet (read-only), loads them
into LiteSVM, and shows that a program-owned account (a PDA signing via `invoke_signed`) can open a Jupiter Perps
position request and add collateral through a CPI, with no `CPINotAllowed` (error 6033). It is a roadmap proof, not
a shipped feature: it backs the claim that a later Talos vault could open a Jupiter Perps hedge on Solana.

## Why the system needs it

The pitch mentions a Solana-native hedge as the roadmap. Without a reproducible proof that claim rests on a log from
Nov 25, 2026 in a folder judges can't run. One command turns it into something anyone can check in a minute. Users:
judges and the team (README "what's verified" section).

## Scope

**In:**

- Port `margin-reserve/sim/jupiter-cpi/{fetch.cjs,test.cjs}` to TypeScript ESM: `sim/jupiter-cpi/fetch.ts` and
  `sim/jupiter-cpi/prove.ts`. Same accounts, seeds, amounts and three cases (direct-wallet control, vault PDA open via
  CPI, vault PDA collateral-only deposit via CPI). Renames: Soterp/Margin Reserve -> Talos.
- `prove.ts` checks results instead of only printing them: each case OK, PositionRequest owner == vault PDA, no
  `CPINotAllowed|6033|0x1791` in the CPI logs. Prints `3/3 OK` and exits 0, otherwise exits 1. Setup logs go quiet;
  only failures print full logs.
- `fetch.ts` writes to `sim/jupiter-cpi/data/` (already git-ignored), skips the download when every file is present
  (`--refresh` forces it), and retries with backoff to respect public RPC limits. The prototype's missing
  `idl_community.json` fallback is dropped: no on-chain IDL means a clear error.
- `sim/jupiter-cpi/lib.ts`: pure helpers with named constants and source links: `elfLength(bytes)` (section-header
  end; program data accounts are zero-padded), `programDataAddress(bytes)`, and `verdict(cases)` (each case OK, owner
  matches, no `CPINotAllowed` in logs -> pass/fail plus the `N/3 OK` line).
- `sim/jupiter-cpi/package.json` + `package-lock.json` (generated in WSL), and a `tsconfig.json` for that folder.
- Root script `cpi-proof`: `npm ci --prefix sim/jupiter-cpi --silent && cd sim/jupiter-cpi && tsx fetch.ts && tsx prove.ts`.
- `docs/jupiter-cpi-proof.md`: the prototype README rewritten (what it proves, what it doesn't, setup, rerun, prior
  work dated Nov 25, 2026). No README inside `sim/` (all docs live in `docs/`).
- Marketing hand-off line in `tasks/marketing/07-from-the-build.md`.

**Out (and where it goes instead):**

- Keeper fulfilment (`increasePosition4` by Jupiter's closed-source keeper) and topping up an already filled
  position: only a small mainnet test answers these; not in the hackathon plan. Stated in the doc.
- Calling Jupiter from the Talos program itself (Squads v4 stands in as the PDA signer): roadmap, after B-43.
- Running `cpi-proof` in CI: it hits mainnet RPC and needs the Linux LiteSVM binary. Run locally in WSL.

## Design

Why a separate package: the proof needs `@coral-xyz/anchor@0.29` (the on-chain Jupiter IDL is the pre-0.30 format,
and 0.29's `Program(idl, programId, provider)` reads it) and `@sqds/multisig`, which bundles its own web3.js. Neither
belongs in the root dependency tree, so `sim/jupiter-cpi` keeps its own `package.json` (`"type": "module"`, pinned:
`litesvm 0.8.0`, `@solana/web3.js ^1.98`, `@coral-xyz/anchor ^0.29`, `@solana/spl-token ^0.3.11`,
`@sqds/multisig ^2.1.3`) and its own lockfile. It runs with the root `tsx`. The root `tsconfig.json` excludes
`sim/jupiter-cpi` (its deps are not installed by root `npm ci`); `lib.ts` is still type-checked because the unit test
imports it. ESLint is not type-aware, so `npm run lint` covers the folder as is.

| File                             | Source / notes                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sim/jupiter-cpi/fetch.ts`       | from `fetch.cjs`: Jupiter Perps + Squads v4 `.so`, on-chain IDL, perpetuals, pool, six custodies, USDC/wSOL mints, Squads program config + treasury                                                                                                                                                                                                      |
| `sim/jupiter-cpi/prove.ts`       | from `test.cjs`; data paths resolved from `import.meta.dirname`; `any` only where the Squads SDK's foreign `PublicKey` type forces it, with a comment                                                                                                                                                                                                    |
| `sim/jupiter-cpi/lib.ts`         | ELF64 `e_shoff` @0x28, `e_shentsize` @0x3a, `e_shnum` @0x3c ([ELF spec](https://refspecs.linuxfoundation.org/elf/gabi4+/ch4.eheader.html)); upgradeable-loader ProgramData header 45 bytes, Program account `programdata_address` @4 ([solana loader-v3 state](https://github.com/anza-xyz/agave/blob/master/sdk/program/src/bpf_loader_upgradeable.rs)) |
| `sim/jupiter-cpi/package.json`   | own deps as above; no scripts beyond what the root calls                                                                                                                                                                                                                                                                                                 |
| `sim/jupiter-cpi/tsconfig.json`  | extends root, includes only this folder                                                                                                                                                                                                                                                                                                                  |
| `tests/unit/jupiter-cpi.test.ts` | unit test for `lib.ts` (ELF length, ProgramData address, verdict)                                                                                                                                                                                                                                                                                        |
| `docs/jupiter-cpi-proof.md`      | proof write-up                                                                                                                                                                                                                                                                                                                                           |

Program IDs (mainnet): Jupiter Perps `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`, pool
`5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq`, SOL custody `7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz`, Squads v4
`SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`.

## Done when

- [ ] `npm run cpi-proof` in WSL (Node 24) prints `3/3 OK`, reports no `CPINotAllowed`, and exits 0 (feature check;
      output count in the PR).
- [ ] A second run skips the download (no RPC calls) and still prints `3/3 OK`.
- [ ] `verdict` fails on a failed case, a wrong owner, or a `CPINotAllowed`/`6033`/`0x1791` log line, and `prove.ts`
      exits 1 on a failing verdict: `tests/unit/jupiter-cpi.test.ts`.
- [ ] `elfLength` returns the section-header end for a real ELF header and ignores trailing zero padding;
      `programDataAddress` reads bytes 4..36: `tests/unit/jupiter-cpi.test.ts`.
- [ ] `docs/jupiter-cpi-proof.md` states what is proven, what is not (keeper fulfilment, filled-position top-up,
      simulator vs mainnet, Squads standing in for Talos) and the Nov 25, 2026 prior-work date.
- [ ] `git status` shows no `data/`, `node_modules`, `.so` or keypair files staged.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit` (new `tests/unit/jupiter-cpi.test.ts`), and the feature check `npm run cpi-proof`.
`test:program` and `lint:rust` must stay green but this PR touches no program or Rust code.

## Risks and open questions

- Jupiter redeploys or changes pool/custody layout: the proof uses whatever is live at fetch time. If it breaks, the
  doc keeps the Nov 25 and this PR's run results; `--refresh` reproduces with current mainnet.
- Public mainnet RPC rate limits (~15 reads per fetch): retries with backoff; `SOLANA_RPC_URL` env overrides the URL.
- Node 22.11 crashed inside LiteSVM's native module in the prototype: `engines` and the doc say Node 24.
- Two `web3.js` copies (Squads SDK's and ours): keys are re-wrapped as in the prototype, which is known to work.
