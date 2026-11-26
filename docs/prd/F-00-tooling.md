# F-00: Tooling, lint, CI, test harness and program skeleton

**Task:** F-00 (B-00, B-01) in `tasks/01-implementation.md` · **Depends on:** none · **PR:** <#, filled at ship>

## What it is

The empty-but-working shell of Talos: one npm package with every dependency later features need, lint and type
rules, a CI workflow, an Anchor workspace whose `talos` program builds (no instructions yet), and the LiteSVM test
harness that loads Circle's real CCTP V2 programs and state. After this PR every later feature only adds its own files.

## Why the system needs it

Every feature (reserve, rescue, sweep, keeper, SDK) is tested against Circle's real CCTP programs in LiteSVM and
checked by the same lint and type rules. Without a shared harness each suite would copy ~80 lines of setup (the
prototype's `run.ts`, `sweep.ts`, `sandbox.ts` all do), and without CI nothing stops slop from merging. Users: every
later feature author, and judges reading a repo that builds and tests with one command.

## Scope

**In:**

- Root `package.json` (`talos`, private, ESM): runtime deps `@nktkas/hyperliquid`, `@pythnetwork/hermes-client`,
  `@pythnetwork/pyth-solana-receiver`, `@solana/spl-token`, `@solana/web3.js`, `dotenv`, `viem`, `litesvm`; dev deps
  `typescript`, `tsx`, `@types/node`, `eslint@9`, `@eslint/js`, `typescript-eslint`, `prettier`. Prototype's
  `jito-ts` override kept. `package-lock.json` generated in WSL (Linux `litesvm` binary) and committed.
- Scripts: `lint`, `format`, `typecheck`, `test:unit`, `test:program`, `fetch:fixtures`, `fetch:fixtures:devnet`,
  `lint:rust`, `check` (lint, typecheck, test:unit, lint:rust, test:program).
- Config: `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.prettierignore`, `.editorconfig`, `.gitattributes`
  (`* text=auto eol=lf`), `.env.example` (Talos names), `.gitignore` fix (see Risks).
- Anchor workspace: `Anchor.toml`, root `Cargo.toml`, `Cargo.lock` (from prototype, pins anchor 1.2.2 tree),
  `programs/talos/Cargo.toml` (features `devnet`, `sandbox = ["devnet"]`, `idl-build`, ...), `programs/talos/src/lib.rs`
  with `declare_id!` and an empty `#[program]` module.
- `tests/helpers/svm.ts`: LiteSVM harness. `tests/fetch-fixtures.ts`: fixture downloader. Committed fixture JSON in
  `tests/fixtures/mainnet/` and `tests/fixtures/devnet/`.
- One smoke test per suite: `tests/unit/fixtures.test.ts`, `tests/program/harness.test.ts`.
- `.github/workflows/ci.yml`; README "Build and test" section.

**Out (and where it goes instead):**

- Any program instruction, account or error code: F-01 onwards. The `errors.rs` enum arrives with F-01; the harness
  only extracts the numeric custom code, it does not name errors.
- SDK, keeper, scripts, sim code: F-01 to F-12. `tsconfig.json` already includes their folders.
- Pyth `PriceUpdateV2` account writer in the harness: F-05 (rescue), the first suite that needs it.
- `test:program` in CI: it needs the Solana toolchain and `anchor build`; installing it in CI costs minutes per run
  for a 2-person hackathon. Run locally in WSL via `npm run check`. Revisit if a regression slips through.
- Cloud keeper box, wallets, deploys (B-02, B-03, B-15): ops, not code.

## Design

Ported from `margin-reserve/` (prototype). Renames: `margin_reserve` -> `talos`, Soterp -> Talos.

| File                                     | Source / notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Anchor.toml`                            | prototype; `[programs.*] talos = "G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY"`; no `[scripts] test` (we use npm)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Cargo.toml`, `Cargo.lock`               | prototype workspace, `overflow-checks = true` in release                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `programs/talos/Cargo.toml`              | prototype's, renamed; anchor-lang 1.2.2 `init-if-needed`, anchor-spl 1.2.2 (`solana-v3`, `token`, `associated_token`, `token_2022`)                                                                                                                                                                                                                                                                                                                                                                                                        |
| `programs/talos/src/lib.rs`              | `declare_id!` + `#[program] pub mod talos {}` (~10 lines)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tests/helpers/svm.ts`                   | from `margin-reserve/tests/run.ts` setup block. Exports: `TMM_V2`, `MT_V2`, `USDC_MINT` (mainnet/devnet), `PROGRAM_ID`; `createSvm({ network, programSo })` loads Circle's two `.so` files and every fixture JSON; `setTime`/`advance` clock helpers; `fundSol`; `setTokenAccount` (writes an SPL account directly, since the mint authority isn't ours); `tokenBalance`; `send(ixs, signers)` returning `{ ok, logs, err, code }` where `code` is the Anchor custom error number parsed from the failure; `expectErrorCode(result, code)` |
| `tests/fetch-fixtures.ts`                | prototype's, output dirs `fixtures/mainnet` and `fixtures/devnet`; `any` in catch replaced with `unknown`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tests/fixtures/{mainnet,devnet}/*.json` | copied from prototype (fetched 2026-11-26). `.so` files stay ignored and are fetched or copied locally                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tests/unit/fixtures.test.ts`            | every fixture JSON parses, has a 32-byte base58 pubkey, and the expected names are present                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `tests/program/harness.test.ts`          | Circle's TMM V2 and MT V2 load as executable in both networks, `talos.so` loads, `send` of a no-op tx succeeds and `send` of an unknown instruction to `talos` fails with Anchor's `InstructionFallbackNotFound` (101) parsed as `code`                                                                                                                                                                                                                                                                                                    |
| `.github/workflows/ci.yml`               | `ubuntu-latest`. Job `ts`: Node 24, `npm ci`, `lint`, `typecheck`, `test:unit`. Job `rust`: stable toolchain, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --lib`                                                                                                                                                                                                                                                                                                                                         |

Program ID and Circle addresses: [Circle CCTP Solana contracts](https://developers.circle.com/cctp/solana-programs).
Lint: `typescript-eslint` recommended (type-aware off, for speed), `no-explicit-any` as error,
`no-unused-vars` with `_` prefix allowed. Prettier: `printWidth 120`, double quotes, trailing commas. Markdown is
formatted too; tables are fine under Prettier.

## Done when

- [ ] `anchor build --arch v0` produces `target/deploy/talos.so`, which loads in LiteSVM: `tests/program/harness.test.ts`.
- [ ] Circle's mainnet and devnet CCTP V2 programs and state accounts load from fixtures: `tests/program/harness.test.ts`.
- [ ] The harness returns the numeric custom error code of a failed tx: `tests/program/harness.test.ts`.
- [ ] Every committed fixture JSON is well formed and none is missing: `tests/unit/fixtures.test.ts`.
- [ ] `npm run check` passes in WSL with zero warnings; `npm run lint`, `typecheck`, `test:unit` pass on Windows too.
- [ ] `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --lib` pass (CI `rust` job).
- [ ] CI is green on the PR (both jobs).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `test:program`, `lint:rust` (all of `npm run check`), plus CI green on GitHub.
Feature-specific: `git ls-files` shows no `.so`, keypair, `.env` or `node_modules`.

## Risks and open questions

- `.gitignore` has `*.keypair.json` but Anchor writes `talos-keypair.json`; add `*-keypair.json` (it's under ignored
  `target/` today, but a copy elsewhere would leak). Fixture `.so` paths change to `tests/fixtures/<net>/`; the
  existing `tests/fixtures/**/*.so` rule covers them, the `fixtures-devnet` rule is dropped.
- `tsx --test` fails on a glob with no matches; the two smoke tests avoid that.
- Node on `/mnt/c` is slow and the Linux `litesvm` binary must be what `npm ci` installs in CI; lockfile is made in WSL.
- Clippy on anchor 1.2.2 macros may warn on an empty program (`unexpected_cfgs`); keep the prototype's `[lints.rust]`
  check-cfg block rather than `allow`-ing lints.
- Fixture staleness: Circle can upgrade its programs; `fetched-at.txt` records the date and `fetch:fixtures` refreshes.

## Plan

Ported from `margin-reserve/` (read-only). Line counts are rough targets; config files are copied or near-copied.

### Steps

1. **Rust workspace** (independent of 2, 3, 6).
   - `Cargo.toml` (~10): prototype workspace (`members = ["programs/*"]`, resolver 2, release `overflow-checks`,
     `lto`, `codegen-units`).
   - `Cargo.lock`: copied from the prototype, crate entry renamed `margin_reserve` -> `talos` (cargo fixes it on the
     first build anyway).
   - `Anchor.toml` (~18): prototype's, `talos = "G1mv..."` on localnet/devnet/mainnet, no `[scripts]` (npm runs tests).
   - `programs/talos/Cargo.toml` (~30): prototype's renamed (`name = "talos"`, Talos description), same features
     (`devnet`, `sandbox = ["devnet"]`, `idl-build`, ...), deps and the `[lints.rust]` check-cfg block.
   - `programs/talos/src/lib.rs` (~10): two-line module doc (job, unaudited), `use anchor_lang::prelude::*;`,
     `declare_id!`, `#[program] pub mod talos {}`.
   - Verify: `anchor build --arch v0` (writes `target/deploy/talos.so`; keypair already in place), `cargo fmt --check`,
     `cargo clippy --all-targets -- -D warnings`, `cargo test --lib`. Add `rustfmt.toml` only if fmt fights the
     macros (the prototype needs none).
2. **npm package and lint config** (independent of 1, 3, 6).
   - `package.json` (~45): `talos`, private, `type: module`, `engines.node >= 24`, deps/devDeps per Scope (versions
     from the prototype root and `tests/package.json`, `litesvm ^0.8.0`), `overrides.jito-ts` kept. Scripts:
     - `lint`: `eslint . && prettier --check .`; `format`: `prettier --write . && eslint . --fix`;
       `typecheck`: `tsc --noEmit`.
     - `test:unit`: `tsx --test "tests/unit/**/*.test.ts"`; `test:program`: same over `tests/program/`. Double quotes
       (escaped in JSON) so the glob reaches Node unexpanded on Windows `cmd` too; single quotes would be passed
       literally there and break `test:unit` on Windows.
     - `fetch:fixtures`: `tsx tests/fetch-fixtures.ts`; `fetch:fixtures:devnet`: same with `--devnet`.
     - `lint:rust`: `cargo fmt --check && cargo clippy --all-targets -- -D warnings`.
     - `check`: `npm run lint && npm run typecheck && npm run test:unit && npm run lint:rust && npm run test:program`.
   - `package-lock.json`: `npm install` in WSL inside the worktree (records the Linux `litesvm` binary).
   - `tsconfig.json` (~15): strict, ES2022, NodeNext, `noEmit`, `skipLibCheck`, `resolveJsonModule`,
     `types: ["node"]`; include `sdk/src`, `keeper/src`, `scripts/src`, `sim`, `tests` (absent folders are fine).
   - `eslint.config.js` (~20): `@eslint/js` recommended + `typescript-eslint` recommended (not type-aware);
     `no-explicit-any: error`; `no-unused-vars` ignoring `^_` args/vars; ignores `node_modules`, `target`, `.anchor`,
     `tests/fixtures`, `sim/out`.
   - `.prettierrc` (~5): `printWidth 120`, double quotes, `trailingComma all`.
   - `.prettierignore` (~8): `package-lock.json`, `Cargo.lock`, `target`, `node_modules`, `.anchor`, `tests/fixtures`,
     `sim/out`, `LICENSE`. Markdown is formatted.
   - `.editorconfig` (~10): utf-8, lf, final newline, 2 spaces; 4 for `*.rs`.
   - `.gitattributes` (~3): `* text=auto eol=lf`, `*.so binary`.
   - `.gitignore`: add `*-keypair.json`; replace the two `.so` rules with `tests/fixtures/**/*.so`.
   - `.env.example` (~8): prototype's variables with Talos wording; only the public RPC URL and zero address as values.
   - Run `npm run format` once so README, CONTRIBUTING and the PRD pass `prettier --check`; keep churn minimal.
3. **Fixtures** (copying is independent; the fetcher needs step 2's deps to typecheck).
   - `tests/fetch-fixtures.ts` (~70): prototype's; output `fixtures/mainnet/` or `fixtures/devnet/`;
     `catch (e: unknown)` with `e instanceof Error ? e.message : String(e)`; header comment says
     `npm run fetch:fixtures[:devnet]`. Not run in this PR (copied fixtures are the same data).
   - `tests/fixtures/mainnet/`: 8 JSON (`custody_usdc`, `local_token_usdc`, `message_transmitter`,
     `remote_token_messenger_19`, `token_messenger`, `token_minter`, `token_pair_19_usdc`, `usdc_mint`) +
     `fetched-at.txt`. `tests/fixtures/devnet/`: the same minus `custody_usdc` and `token_pair_19_usdc` (6 JSON) +
     `fetched-at.txt`. Copied verbatim from the prototype. `.so` files are already local and ignored.
4. **Harness** `tests/helpers/svm.ts` (~110; after step 2).
   - Constants with Circle source links: `TMM_V2`, `MT_V2`, `USDC_MINT = { mainnet, devnet }`, `PROGRAM_ID`,
     fixture dir URLs, `TALOS_SO` (`target/deploy/talos.so`).
   - `createSvm({ network = "mainnet", programSo = TALOS_SO })` (`programSo: null` for Circle-only suites such as
     sweep): new `LiteSVM`, add talos, both Circle `.so`, `setAccount` for every fixture JSON; throws "run npm run
     fetch:fixtures" if a `.so` is missing. Returns a `Harness` object (no module-level state):
     - `svm`, `now()`, `setTime(t)`, `advance(secs)`
     - `fundSol(pk, sol = 10)`, `setTokenAccount(addr, owner, amount, mint = USDC_MINT[network])`, `tokenBalance(addr)`
     - `send(ixs, signers, cuLimit = 400_000)` -> `{ ok, logs, err, code? }`; `code` parsed from the
       `custom program error: 0x..` log line (fallback: `Custom(n)` in the error string); expires the blockhash after.
   - `expectErrorCode(result, code)` (exported, pure): assertion that fails with the last 8 log lines.
5. **Smoke tests** (after 1, 3, 4; the two files are independent of each other).
   - `tests/unit/fixtures.test.ts` (~30): `node:test`, reads both fixture dirs with `node:fs`; no `litesvm` import,
     so it runs on Windows.
   - `tests/program/harness.test.ts` (~45): `node:test` + `node:assert/strict`, uses `createSvm`.
6. **CI** `.github/workflows/ci.yml` (~40, independent): on push to `main` and pull requests. Job `ts`:
   `actions/checkout@v4`, `actions/setup-node@v4` (Node 24, npm cache), `npm ci`, `npm run lint`,
   `npm run typecheck`, `npm run test:unit`. Job `rust`: `dtolnay/rust-toolchain@stable` (`rustfmt`, `clippy`),
   `Swatinem/rust-cache@v2`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --lib`.
7. **README** (~15 lines): "Build and test" section: WSL one-liner, `npm install`, `anchor build --arch v0`,
   `npm run fetch:fixtures` (and `:devnet`), `npm run check`; note that CI skips `test:program` and why.
8. **Gate**: `npm run check` in WSL; `npm run lint`, `typecheck`, `test:unit` on Windows;
   `git ls-files | grep -E '\.so$|keypair|\.env$|node_modules'` prints nothing. Commit
   `F-00: tooling, lint, CI, test harness and program skeleton`.

**Parallel:** 1, 2, 3 and 6 at the same time; 4 after 2; 5 after 1, 3, 4; 7 any time; 8 last.

### Test cases

| Done-when item                                                  | Test                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `talos.so` builds and loads                                     | `harness.test.ts` "talos program loads": `createSvm()` succeeds and the `PROGRAM_ID` account is executable                                                                                                                                                                                              |
| Circle programs and state load (both networks)                  | `harness.test.ts` "loads Circle CCTP V2 on <net>" (loop over mainnet, devnet): `TMM_V2` and `MT_V2` executable; `message_transmitter` and `usdc_mint` match their fixture's owner and data length; `tokenBalance` reads back a `setTokenAccount` amount                                                 |
| Harness returns the custom error code                           | `harness.test.ts` "unknown instruction returns 101": 8 zero bytes to `PROGRAM_ID` gives `ok === false`, `code === 101` (`InstructionFallbackNotFound`); `expectErrorCode(r, 101)` passes, `expectErrorCode(r, 102)` throws. "valid tx succeeds": SOL transfer between funded keys gives `ok`, no `code` |
| Fixtures well formed, none missing                              | `fixtures.test.ts`: the expected name set per network exists; each JSON has `pubkey` and `owner` decoding to 32 bytes, positive integer `lamports`, `executable === false`, base64 `data` that round-trips; `usdc_mint.pubkey` equals the network's USDC mint; `fetched-at.txt` parses as a date        |
| `npm run check` with zero warnings; Windows lint/typecheck/unit | step 8                                                                                                                                                                                                                                                                                                  |
| Rust fmt/clippy/test                                            | step 1 verify, CI `rust` job                                                                                                                                                                                                                                                                            |
| CI green                                                        | PR checks                                                                                                                                                                                                                                                                                               |
| Guard: no secrets or binaries committed                         | step 8 `git ls-files` grep                                                                                                                                                                                                                                                                              |

Expected size: about 450 lines added, not counting `package-lock.json`, `Cargo.lock` and fixture JSON.
