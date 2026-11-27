# Contributing to Talos

Every change is one feature, one PRD, one pull request. Keep it small: if a change can be written short, write it short.

## The loop

1. **Pick** a feature from the task list (`../tasks/01-implementation.md`, outside this repo). If it is really several
   features, split it there first and pick one.
2. **PRD with the plan**: copy [docs/prd/TEMPLATE.md](docs/prd/TEMPLATE.md) to `docs/prd/F-NN-<slug>.md`. Say what
   it is, why the system needs it, what is in and out of scope, the files you will touch and in what order, how we
   know it's done, and which checks gate it. One document: the PR links it instead of repeating the plan.
3. **Code** on a branch `feat/F-NN-<slug>`, in its own git worktree so features can be built in parallel.
4. **One adversarial review** covering correctness, security, simplicity, tests and docs. Fix what it confirms, and
   say in the PR what was rejected and why.
5. **Ship**: rebase on `main`, run `npm run check`, open the PR, squash-merge, and delete the branch.

## Layout

| Folder            | What lives there                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `programs/talos/` | Anchor program (Rust)                                                                                                                  |
| `sdk/src/`        | TypeScript SDK: CCTP encoding, program client, alarm math, sweep                                                                       |
| `keeper/src/`     | The off-chain keeper                                                                                                                   |
| `scripts/src/`    | Owner CLI and one-off chain scripts                                                                                                    |
| `sim/`            | Replays and proofs (data downloads are not committed)                                                                                  |
| `app/`            | The web app (Vite + React + TypeScript, own `package.json`); design tokens in `app/src/tokens.css`                                     |
| `tests/`          | **All** tests, one folder per area: `tests/unit/` (any OS), `tests/program/` (LiteSVM, Linux/WSL), `tests/helpers/`, `tests/fixtures/` |
| `docs/`           | **All** docs: `docs/prd/` (one PRD per feature), `docs/design/`, plus one file per topic (security model, replays, ...)                |

Tests never live next to source, and docs never live inside tests. One test file per feature area, not one big file.

## Code rules

- TypeScript, strict, ESM. No `any` unless an external API forces it, and then say why in a comment.
- Pure functions for encoding and math; I/O at the edges. No global mutable state outside entry points.
- Comments explain _why_, never restate _what_. Each module starts with one or two lines on its job.
- Byte layouts and magic numbers get a named constant and a source link (Circle, Pyth, Hyperliquid docs or code).
- Rust: `cargo fmt`, `clippy -D warnings`, checked arithmetic, one error variant per guard.
- No secrets in the repo: `.env`, `keys/` and `*-keypair.json` are ignored. Use `.env.example` to document variables.

## Checks

| Command                | What                                                                                                        | Where            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| `npm run lint`         | ESLint + Prettier check                                                                                     | any OS           |
| `npm run typecheck`    | `tsc --noEmit`                                                                                              | any OS           |
| `npm run test:unit`    | `node --test` over `tests/unit/`                                                                            | any OS           |
| `npm run test:program` | LiteSVM suites in `tests/program/` (needs `npm run build:sandbox` after every program change, and fixtures) | Linux / WSL      |
| `npm run lint:rust`    | `cargo fmt --check` + `cargo clippy -D warnings`                                                            | any OS with Rust |
| `npm run app:lint`     | ESLint over `app/` (root rules + React hooks)                                                               | any OS           |
| `npm run app:build`    | strict `tsc` + `vite build` of `app/`                                                                       | any OS           |
| `npm run check`        | everything above that runs on this machine                                                                  |                  |

Install the app's own dependencies once with `npm ci --prefix app` (the app checks need them).

On this team's Windows machines run Node and Anchor inside WSL:

```bash
wsl -e bash -lc 'source ~/.cargo/env; export PATH=$HOME/node24/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH; cd /mnt/c/Users/patri/Documents/dev3pack/talos && npm run check'
```

## Commits and PRs

- Squash-merge, so the PR title is the commit: `F-NN: <what it does>`.
- PR body: link the PRD (which holds the plan), the checks you ran with their output counts, and the review outcome.
- Anything a feature proves that would help the pitch (a number, a verified claim, a demo moment) goes in
  `../tasks/marketing/07-from-the-build.md`, outside the repo, with the PR number.
