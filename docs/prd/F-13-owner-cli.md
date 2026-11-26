# F-13: Owner CLI for reserves (`npm run reserve`)

**Task:** F-13 (B-11 owner tooling) in `tasks/01-implementation.md` · **Depends on:** F-10 (SDK), F-01 (owner builders) · **PR:** [#14](https://github.com/patrick-steve/talos/pull/14)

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

## Plan

Steps in order. Steps 1 to 3 are the code path; 4 and 5 are independent of each other and of 2 to 3 once step 1's
exported names are fixed; 6 runs last.

1. **`scripts/src/reserve.ts` (~150 lines)**: module header, then:
   - `UsageError`, `USAGE` text (the seven commands with their flags, as in the prototype header).
   - `parseArgs(argv)`: command from `argv[0]`, positional amount or price from `argv[1]`, flags from a fixed allow
     list per command (unknown flag or command throws). `--hl` required (no `HL_RECIPIENT` fallback, so a stray env
     value can't pick the reserve), checked with `/^0x[0-9a-fA-F]{40}$/`. Amounts and prices: finite and `> 0`.
     `--coin` must be a key of `PYTH_FEEDS` and `--side long|short`, both required; `--keeper` via `new PublicKey`;
     integer flags (`--tol-bps`, `--max-age`, `--cooldown`, `--keeper-move-bps`) non-negative integers.
   - `plan(c, owner, mint)`: one SDK call per command (table in Design); `init` fills `ReserveParams` from flags with
     `DEFAULTS` and `PYTH_FEEDS`. Returns `{ summary, ixs }`.
   - `describe(ix)`: program id, instruction name looked up from `DISC` by the first 8 data bytes, accounts with
     `signer`/`writable` flags.
   - `status(conn, owner, hl, log)`: `getReserve`; prints the prototype's field set, or `no reserve yet at <pda>`.
   - `run(argv, deps)`: parse, then `status` read only, or log plan + `describe` per ix; call `deps.sign(ixs)` only on
     `--send`, then `status`. Errors throw.
   - Entry point under `if (import.meta.main)`: `dotenv/config`, keypair from `SOLANA_KEYPAIR_PATH` (read only after
     parse succeeds), `Connection(SOLANA_RPC_URL)`, mint from `USDC_MINT` or `USDC_MINT_MAINNET`, and a `sign` that
     prepends `setComputeUnitPrice(50_000)`, signs, sends and confirms. `UsageError` prints usage, exit 1.
     Check first that `import.meta.main` is set under `tsx` on Node 24; if not, use the `argv[1]` fallback.
2. **`package.json` (+1)**: `"reserve": "tsx scripts/src/reserve.ts"`.
3. **`.env.example` (+2)**: add `reserve` to the readers of `SOLANA_RPC_URL` and `SOLANA_KEYPAIR_PATH` (owner key for
   `reserve`), and an optional `USDC_MINT=` line.
4. **`tests/unit/owner-cli.test.ts` (~130 lines)**: a fixed owner `Keypair` (generated, never funded), a fake `conn`
   counting `getAccountInfo` calls and returning canned Reserve bytes (built the way
   `tests/unit/program-sdk.test.ts` builds its `decodeReserve` round-trip) and a vault token account (`AccountLayout`),
   a fake `sign` that records its argument, a `log` that collects lines. Cases:
   - parse: each of the seven commands with valid input returns the expected values (`deposit 25` gives 25, `init`
     picks up `--shrink`, caps and side).
   - refusal: `deposit 0`, `deposit -5`, `deposit abc`, `--hl 0x123`, missing `--hl`, `--coin DOGE`, `--side up`,
     `--keeper nope`, `frobnicate`, `deposit 5 --bogus` all throw `UsageError` via `run`, and `conn` + `sign` saw 0 calls.
   - dry `deposit 25`: one ix, `keys` and `data` deep-equal `depositIx(...)` from the SDK; `sign` never called.
   - dry `withdraw`, `pause`, `unpause`, `set-alarm`, `init`: each equals its SDK builder byte for byte; the only
     signer key in each is the owner.
   - `--send`: `sign` called once with exactly the planned ixs (fake sign, no network).
   - `status`: reserve present prints owner, alarm, paused, vault USDC, and `sign` uncalled; reserve absent prints
     `no reserve`, returns 0.
   - guard: read `scripts/src/reserve.ts` and assert no `TransactionInstruction(` construction (`DISC` is
     only read, for names in the summary).
   - guard: summary contains the instruction name (`deposit`, `setPaused`, ...) so the plan print is meaningful.
5. **`docs/owner-cli.md` (~70 lines)** + **`README.md` (+1 docs line)**: setup (`.env`), each command with an example,
   dry run vs `--send`, the safety rules: withdraw works when paused (pause, then withdraw to leave), the keeper can't
   withdraw (F-01 test in `tests/program/owner.test.ts`), the owner key is a hot key so keep only reserve funds on it.
6. **Checks**: `npm run lint`, `typecheck`, `test:unit`, `lint:rust`, `test:program` in WSL (no program change, so no
   rebuild). Feature check: `npm run reserve -- status --hl 0x..` read-only on mainnet and a dry-run `deposit 25`,
   output pasted in the PR. Never `--send`.

Total new code about 280 lines (script 150, test 130) plus docs.
