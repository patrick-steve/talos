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

| File | Source / notes |
|---|---|
| `Anchor.toml` | prototype; `[programs.*] talos = "G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY"`; no `[scripts] test` (we use npm) |
| `Cargo.toml`, `Cargo.lock` | prototype workspace, `overflow-checks = true` in release |
| `programs/talos/Cargo.toml` | prototype's, renamed; anchor-lang 1.2.2 `init-if-needed`, anchor-spl 1.2.2 (`solana-v3`, `token`, `associated_token`, `token_2022`) |
| `programs/talos/src/lib.rs` | `declare_id!` + `#[program] pub mod talos {}` (~10 lines) |
| `tests/helpers/svm.ts` | from `margin-reserve/tests/run.ts` setup block. Exports: `TMM_V2`, `MT_V2`, `USDC_MINT` (mainnet/devnet), `PROGRAM_ID`; `createSvm({ network, programSo })` loads Circle's two `.so` files and every fixture JSON; `setTime`/`advance` clock helpers; `fundSol`; `setTokenAccount` (writes an SPL account directly, since the mint authority isn't ours); `tokenBalance`; `send(ixs, signers)` returning `{ ok, logs, err, code }` where `code` is the Anchor custom error number parsed from the failure; `expectErrorCode(result, code)` |
| `tests/fetch-fixtures.ts` | prototype's, output dirs `fixtures/mainnet` and `fixtures/devnet`; `any` in catch replaced with `unknown` |
| `tests/fixtures/{mainnet,devnet}/*.json` | copied from prototype (fetched 2026-11-26). `.so` files stay ignored and are fetched or copied locally |
| `tests/unit/fixtures.test.ts` | every fixture JSON parses, has a 32-byte base58 pubkey, and the expected names are present |
| `tests/program/harness.test.ts` | Circle's TMM V2 and MT V2 load as executable in both networks, `talos.so` loads, `send` of a no-op tx succeeds and `send` of an unknown instruction to `talos` fails with Anchor's `InstructionFallbackNotFound` (101) parsed as `code` |
| `.github/workflows/ci.yml` | `ubuntu-latest`. Job `ts`: Node 24, `npm ci`, `lint`, `typecheck`, `test:unit`. Job `rust`: stable toolchain, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --lib` |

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
