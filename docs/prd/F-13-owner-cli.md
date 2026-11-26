# F-13: Owner CLI for reserves (`npm run reserve`)

**Task:** F-13 (B-11 owner tooling) in `tasks/01-implementation.md` · **Depends on:** F-10 (SDK), F-01 (owner builders) · **PR:** <#, filled at ship>

## What it is

A terminal tool for the trader to run their own reserve until the web app exists: `npm run reserve -- <command>`
with `init`, `deposit`, `withdraw`, `status`, `pause`, `unpause` and `set-alarm`. Every state-changing command
prints what it will do and a summary of the instruction, and sends nothing unless `--send` is given. `status` only
reads. It signs with the owner's own key from `SOLANA_KEYPAIR_PATH` and never touches the keeper key.

## Why the system needs it

Without it the only way to create, fund, pause or empty a reserve is hand-built transactions or the LiteSVM tests.
The demo run (B-04), the judge walkthrough and the "owner can always exit" claim need a short, safe command for
each owner action. Users: the trader (us, for the mainnet run), judges reading how an owner controls their money.

## Scope

**In:**

- `scripts/src/reserve.ts`, ported from `margin-reserve/scripts/src/reserve.ts`, rebuilt on `sdk/src/index.ts` only:
  `withdraw`, `setPaused`, `getReserve`, `PYTH_FEEDS`, `DEFAULTS` and the re-exported `initReserveIx`, `depositIx`,
  `updateAlarmIx`, `reservePda`, `vaultAta`. No instruction bytes built in the script.
- `package.json` script `"reserve": "tsx scripts/src/reserve.ts"`.
- Dry run by default (print plan + instruction summary); `--send` signs and sends, then prints `status`.
- Validation before any network or key access: unknown command or flag, missing or malformed `--hl`
  (`0x` + 40 hex), non-positive or non-numeric amounts and prices, unknown coin, side not `long|short`,
  invalid `--keeper` pubkey. Prints usage and exits 1.
- `.env.example`: note that `reserve` reads `SOLANA_RPC_URL`, `SOLANA_KEYPAIR_PATH` (owner key) and optional `USDC_MINT`.
- `tests/unit/owner-cli.test.ts`, `docs/owner-cli.md`, a line in `README.md` docs list.

**Out (and where it goes instead):**

- Simulation (`simulateTransaction`) of the dry run: dropped; the prototype's `--dry` simulated with a signed tx.
  A dry run here needs no RPC. LiteSVM suites (F-01, F-10) already prove the instructions execute.
- `update_params` (caps, keeper rotation) as a command: not in the brief; follow-up if the demo needs it.
- Devnet / sandbox program targeting (`--program`): F-09 judges use the sandbox docs; follow-up if needed.
- Web app owner flow: B-31.

## Design

`scripts/src/reserve.ts` (~150 lines) splits pure parts from I/O so the test drives them without a network:

- `parseArgs(argv): Command` — returns `{ cmd, hl, send, ... }` with numbers already validated; throws `UsageError`.
- `plan(cmd, owner, mint): { summary: string[]; ixs: TransactionInstruction[] }` — the SDK calls per command:

| Command                                                     | SDK call                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| `init --hl --coin --side --alarm --keeper [caps, --shrink]` | `initReserveIx` with `PYTH_FEEDS[coin]` and `DEFAULTS`       |
| `deposit <usdc> --hl`                                       | `depositIx` (owner ATA from `getAssociatedTokenAddressSync`) |
| `withdraw <usdc> --hl`                                      | `withdraw()`                                                 |
| `pause` / `unpause --hl`                                    | `setPaused()`                                                |
| `set-alarm <price> --hl`                                    | `updateAlarmIx` (owner signer)                               |
| `status --hl`                                               | `getReserve()` (read only)                                   |

- `run(argv, deps: { conn; owner: PublicKey; sign?: (tx) => Promise<string>; log })` — `status` reads via `conn`;
  other commands log the plan, and call `sign` only when `--send`. The entry point (`import.meta.main` guard) loads
  dotenv, reads the keypair and builds `Connection` + a sender with a compute-unit price (as in the prototype).
- Init defaults match the prototype and the SDK: per-rescue 50 USDC, per-hour 2 × per-rescue, fee cap 0.5,
  tolerance 50 bps, age 60 s, cooldown 30 s, keeper move 1000 bps (`DEFAULTS` in `sdk/src/index.ts`).
- Instruction summary: program id, name (from the discriminator in `DISC`), each account with signer/writable
  flags, and the decoded amount or price.

Files after this PR: `scripts/src/reserve.ts`, `tests/unit/owner-cli.test.ts`, `docs/owner-cli.md`, edits to
`package.json`, `.env.example`, `README.md`.

## Done when

All in `tests/unit/owner-cli.test.ts`:

- [ ] `parseArgs` accepts each of the seven commands with valid input and returns the parsed values.
- [ ] Bad input is refused before any I/O: amount `0`, `-5`, `abc`; `--hl 0x123`; missing `--hl`; unknown coin;
      `--side up`; bad `--keeper`; unknown command and unknown flag. A fake `conn` records zero calls.
- [ ] Dry run of `deposit 25` builds one `depositIx` equal (keys and data) to the SDK's, and `sign` is never called.
- [ ] Dry run of `withdraw`, `pause`, `unpause`, `set-alarm` and `init` each match the SDK builder output byte for
      byte; the owner is the only signer in each.
- [ ] With `--send` and an injected fake `sign`, `sign` gets exactly the planned instructions (no real send).
- [ ] `status` with a fake `conn` returning a reserve prints its fields and never calls `sign`; a missing reserve
      prints "no reserve" and exits 0.
- [ ] The script contains no `TransactionInstruction(` construction (grep check in the test): SDK only.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit` (new suite), `test:program` and `lint:rust` (unchanged, must stay green).
Feature-specific: `npm run reserve -- status --hl 0x..` against mainnet read-only (no reserve yet is fine) and a
dry-run `deposit` print, pasted in the PR. Never run with `--send`.

## Risks and open questions

- The CLI owner key is a hot key on disk; docs say to keep only the reserve's funds on it. The keeper key is never
  read, and the program rejects a keeper signer on `withdraw` (F-01 `tests/program/owner.test.ts`), so the docs
  can state "the keeper can't withdraw" with a test to point to.
- `withdraw` works while paused (program rule, F-01): docs say pause first, then withdraw, to leave cleanly.
- `import.meta.main` needs Node 24 (repo engine is `>=24`); fallback is comparing `process.argv[1]` to the file URL.
