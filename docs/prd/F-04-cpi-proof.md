# F-04: Jupiter Perps CPI proof as one command

**Task:** F-04 (B-42) in `tasks/01-implementation.md` · **Depends on:** F-00 · **PR:** [#4](https://github.com/patrick-steve/talos/pull/4)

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
- [ ] `verdict` fails on a failed case, a wrong owner, a vault case not run as a CPI, or a `CPINotAllowed`/`6033`/`0x1791`
      log line (`tests/unit/jupiter-cpi.test.ts`); `prove.ts` exits 1 on a failing verdict (checked by review).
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

## Plan

Ordered steps. Steps 1-2 come first (everything imports `lib.ts` or needs the package installed). Steps 3, 4 and 6 are
independent of each other once 1-2 exist; step 5 needs 3 and 4; step 7 needs step 5's run output.

1. **Package and config** (~40 lines)
   - `sim/jupiter-cpi/package.json`: `"type": "module"`, `"private": true`, `engines.node >=24`, the five pinned deps
     from Design; no scripts.
   - `sim/jupiter-cpi/package-lock.json`: generated by `npm install --prefix sim/jupiter-cpi` in WSL, Node 24.
   - `sim/jupiter-cpi/tsconfig.json`: extends `../../tsconfig.json`, `include: ["."]`, `exclude: ["data", "node_modules"]`.
   - `tsconfig.json` (root): add `sim/jupiter-cpi` to `exclude` (its deps are not in the root install).
   - `.prettierignore`: add `sim/jupiter-cpi/data/` (fetched JSON must not be format-checked).
   - `package.json` (root): `"cpi-proof": "npm ci --prefix sim/jupiter-cpi --silent && tsc -p sim/jupiter-cpi && tsx
sim/jupiter-cpi/fetch.ts && tsx sim/jupiter-cpi/prove.ts"`. No `cd`: both scripts resolve `data/` from
     `import.meta.dirname`, and imports resolve from the file's own `node_modules`. `tsc -p` is the type guard for
     `fetch.ts`/`prove.ts`, which root `typecheck` excludes.
2. **`sim/jupiter-cpi/lib.ts`** (~45 lines) - pure, imports nothing outside `node:` so the root typecheck and unit
   test need no sim deps.
   - `elfLength(bytes: Uint8Array): number` = `e_shoff`(u64 @0x28) + `e_shentsize`(u16 @0x3a) x `e_shnum`(u16 @0x3c);
     throws on a missing `\x7fELF` magic or a result past `bytes.length`.
   - `programDataAddress(programAccount: Uint8Array): Uint8Array` = bytes 4..36; throws if the loader enum tag
     (u32 @0) is not 2 (`Program`).
   - `PROGRAM_DATA_HEADER = 45` (exported; used by `fetch.ts` to strip the ProgramData header).
   - `CPI_BLOCKED = /CPINotAllowed|6033|0x1791/`.
   - `verdict(cases: { label; ok; ownerMatches?; logs }[]): { pass: boolean; line: string; failures: string[] }`:
     a case fails if `!ok`, `ownerMatches === false`, or any log matches `CPI_BLOCKED`; `line` is `N/3 OK`
     (N of `cases.length`).
3. **`sim/jupiter-cpi/fetch.ts`** (~70 lines) - port of `fetch.cjs`, same accounts and file names.
   - `SOLANA_RPC_URL` env or public mainnet; `get()` with 5 retries and linear backoff (as prototype).
   - Skip entirely (no `Connection` call) when every expected file exists in `data/`; `--refresh` forces it. Expected
     list: `jup_perps.so`, `squads.so`, `jup_idl_onchain.json`, `perpetuals`, `pool`, `usdc_mint`, `wsol_mint`,
     `custody_0..5`, `squads_program_config`, `squads_treasury` (`.json`).
   - Uses `programDataAddress` + `PROGRAM_DATA_HEADER` from `lib.ts`.
   - No on-chain IDL -> throw a clear error (the `idl_community.json` fallback is dropped). Treasury fetch is required
     (the prove step's `setAccount` loop needs it for `multisigCreateV2`).
4. **`sim/jupiter-cpi/prove.ts`** (~170 lines) - port of `test.cjs`, same keys, seeds, counters (1111/2222/3333),
   amounts and three cases.
   - `send()` returns `{ ok, logs, err }` and prints nothing on success; on failure prints the label, error and logs.
   - Debug lines (`step: blockhash`, key dump, tx size) removed. One helper `toLocal(ix)` replaces the two copies of the
     Squads-key re-wrap; `any` only on the Squads SDK's foreign types, each with a one-line comment.
   - After the CPI case: decode `PositionRequest` and set `ownerMatches = req.owner.equals(vaultPda)`.
   - Feeds the three cases to `verdict`, prints one line per case, `CPINotAllowed seen: false|true`, then `line`;
     `process.exit(v.pass ? 0 : 1)`. Uncaught error -> exit 1.
5. **Run it** in WSL: `npm run cpi-proof` twice (second run must log the skip and make no RPC calls); record `3/3 OK`
   and the Jupiter deployed slot for the PR and the doc.
6. **`tests/unit/jupiter-cpi.test.ts`** (~60 lines) and **`docs/jupiter-cpi-proof.md`** (~45 lines)
   - Test builds a 64-byte synthetic ELF64 header in a `Buffer` (magic, `e_shoff`, `e_shentsize`, `e_shnum`) plus
     trailing zeros; no fixture files.
   - Doc: question, answer, setup (LiteSVM 0.8.0, Node 24, WSL, Squads v4 as PDA signer), results table from step 5,
     what is proven, what is NOT (keeper fulfilment, filled-position top-up, simulator vs mainnet, Squads standing in
     for Talos), rerun (`npm run cpi-proof`, `--refresh`, `SOLANA_RPC_URL`), prior work Nov 25, 2026
     (`analysis/jupiter-cpi-test`, then `margin-reserve/sim/jupiter-cpi`).
7. **Marketing hand-off** (1 row) in `../tasks/marketing/07-from-the-build.md` (outside the repo, not committed here):
   "a program-owned PDA can open and fund a Jupiter Perps position request via CPI; no CPINotAllowed", evidence
   `npm run cpi-proof` 3/3 OK, safe "with caveat: request creation in LiteSVM, not keeper fill".

Estimated total committed: ~430 lines plus the lockfile. No Rust, program, SDK or root dependency changes.

### Test cases

| #   | Done-when item                                                       | How it is checked                                                                                              |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | `npm run cpi-proof` prints `3/3 OK`, no `CPINotAllowed`, exit 0      | run in WSL; `echo $?` = 0; output pasted in PR                                                                 |
| 2   | second run skips the download                                        | run again; log shows the skip line and no `retry`/`saved` lines; still `3/3 OK`                                |
| 3a  | `verdict` passes 3 OK cases with matching owner and clean logs       | unit: `pass === true`, `line === "3/3 OK"`                                                                     |
| 3b  | `verdict` fails a failed case                                        | unit: one `ok: false` -> `pass === false`, `"2/3 OK"`, failure names the label                                 |
| 3c  | `verdict` fails a wrong owner                                        | unit: `ownerMatches: false` with `ok: true` -> fail                                                            |
| 3d  | `verdict` fails on each of `CPINotAllowed`, `6033`, `0x1791` in logs | unit: three sub-cases, each fails                                                                              |
| 3e  | `prove.ts` exits 1 on a failing verdict                              | covered by 3b-3d (exit is the one line `process.exit(v.pass ? 0 : 1)`); checked by review, not a separate test |
| 4a  | `elfLength` = section-header end                                     | unit: header with `e_shoff=200, e_shentsize=64, e_shnum=3` -> 392                                              |
| 4b  | trailing zero padding ignored                                        | unit: same header in a 4096-byte zero-padded buffer -> still 392                                               |
| 4c  | `programDataAddress` reads bytes 4..36                               | unit: tag 2 + 32 known bytes + junk -> those 32 bytes                                                          |
| 5   | doc states proven / not proven / Nov 25, 2026                        | review against the list in Done when                                                                           |
| 6   | nothing ignored is staged                                            | `git status --short` before commit: no `data/`, `node_modules`, `.so`, keypair                                 |

Guards (unit): `elfLength` throws on bad magic and on a length past the buffer; `programDataAddress` throws on a
non-`Program` tag; `verdict` on an empty list does not pass. Lint/typecheck guards: root `typecheck` still passes
with `sim/jupiter-cpi` excluded; `tsc -p sim/jupiter-cpi` passes inside `cpi-proof`; `npm run lint` passes with
`data/` present. `test:program` and `lint:rust` rerun unchanged.
