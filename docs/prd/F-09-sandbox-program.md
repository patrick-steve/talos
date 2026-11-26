# F-09: Judge sandbox program build (devnet-only mock price)

**Task:** B-28 (program side) in tasks/01-implementation.md · **Depends on:** F-05, F-00 · **PR:** [#11](https://github.com/patrick-steve/talos/pull/11)

## What it is

A second build of the Talos program, compiled with the `sandbox` cargo feature, for devnet only. It adds one
instruction, `sandbox_set_price(price_e8)`, that lets a reserve's owner or keeper store a mock price for **that
reserve** in a `MockPrice` PDA, and `rescue` accepts that account in place of a Pyth update. Everything else is the
real program: caps, cooldown, staleness, the fixed recipient and the real Circle CCTP V2 devnet burn to the
HyperEVM testnet forwarder, which credits the trader's Hyperliquid testnet perps balance.

## Why the system needs it

A judge can't wait for SOL to crash or fund a mainnet reserve. With the sandbox build deployed on devnet, anyone can
press "crash" (F-12, keeper side) and watch a real Solana transaction burn devnet USDC and land on Hyperliquid
testnet, without funding anything. The mainnet build must stay unaffected: there, the instruction always fails and a
program-owned "price" is never accepted, so the mock path cannot exist on mainnet.

## Scope

**In:**

- `programs/talos/src/errors.rs`: `SandboxOnly` appended **last** (6020), so earlier codes don't move.
- `programs/talos/src/state.rs`: `MockPrice { reserve: Pubkey, price_e8: u64, publish_time: i64 }` (`InitSpace`) and
  `MOCK_PRICE_SEED = b"mock_price"`.
- `programs/talos/src/lib.rs`: `sandbox_set_price` (first line `require!(cfg!(feature = "sandbox"), SandboxOnly)`,
  then `price_e8 > 0` else `InvalidPrice`, signer = owner or keeper else `NotOwnerOrKeeper`; sets the price and
  `publish_time = Clock::unix_timestamp`), the `SandboxSetPrice` accounts struct (signer mut, reserve,
  `mock_price` `init_if_needed` with seeds `[MOCK_PRICE_SEED, reserve]`, system program), and
  `read_rescue_price(acc, reserve, feed_id)` with the `#[cfg(feature = "sandbox")]` branch: if `acc.owner == crate::ID`,
  deserialize `MockPrice` (checks its discriminator) and require `m.reserve == reserve` else `InvalidPriceAccount`.
- `Cargo.toml`: `sandbox = ["devnet"]` is already declared by F-00 (checked); no change.
- `package.json`: `build:sandbox` = `anchor build --arch v0 -- --features sandbox && cp target/deploy/talos.so
target/deploy/talos_sandbox.so && anchor build --arch v0` (mainnet `talos.so` rebuilt last). `lint:rust` also runs
  `cargo clippy --features sandbox -- -D warnings` so the cfg branch can't rot.
- `sdk/src/program.ts`: `DISC.sandboxSetPrice`, `DISC.mockPriceAccount`, `ERR.SandboxOnly`, `mockPricePda(reserve)`,
  `sandboxSetPriceIx({ signer, reserve, priceE8 })`.
- `tests/helpers/svm.ts`: `TALOS_SANDBOX_SO` path next to `TALOS_SO`.
- `tests/program/sandbox.test.ts`, `tests/program/sandbox-off.test.ts`, `tests/unit/program-sdk.test.ts` additions.
- `docs/sandbox.md` (new), plus `sandbox_set_price` / `MockPrice` / `SandboxOnly` rows in `docs/program.md`.

**Out (and where it goes instead):**

- Keeper `POST /crash`, `/reset`, `/price` endpoints and sandbox keeper config: F-12.
- Deploying the sandbox build to devnet and funding it (needs devnet SOL + faucet USDC from the user): B-15.
- The frontend crash button and "test mode" labelling: frontend tasks (B-30+).
- Security-model write-up of the sandbox: F-14 (links `docs/sandbox.md`).

## Design

Ported from `margin-reserve/programs/margin_reserve/src/{lib,state,errors}.rs`, `sdk/src/program.ts`,
`tests/sandbox.ts` and the "sandbox is off" block of `tests/run.ts`. Names, account order and arg layout unchanged:

| Item                   | Layout                                                                    | Discriminator (sha256 [..8])                              |
| ---------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| `sandbox_set_price` ix | disc[8] \| price_e8 u64 LE; keys: signer (w,s), reserve, mock (w), system | `global:sandbox_set_price` = [164,0,222,45,126,71,10,233] |
| `MockPrice` account    | disc[8] \| reserve[32] \| price_e8 u64 \| publish_time i64 (56 bytes)     | `account:MockPrice` = [2,6,235,132,88,250,211,139]        |

Why it can't reach mainnet: `sandbox` implies `devnet`, so a sandbox build is compiled against the devnet USDC mint
and the testnet forwarder and can't move mainnet USDC. The mainnet build has no MockPrice branch at all: a
program-owned account fails `read_price_update`'s owner check (`InvalidPriceAccount`), and `sandbox_set_price`'s
handler always fails `SandboxOnly` (or an earlier account check fails), so the transaction reverts and nothing is
written. The instruction is compiled into both builds so the IDL and
discriminators are identical.

Tests can't silently use the wrong binary: `sandbox.test.ts` loads `talos_sandbox.so` with `network: "devnet"` and
first asserts that the file differs from `talos.so`, is no older than any `programs/talos/src` file, and that `sandbox_set_price` succeeds (not 6020);
`sandbox-off.test.ts` loads `talos.so` and asserts 6020. A missing `talos_sandbox.so` fails with "run npm run
build:sandbox" rather than skipping. A separate `sandbox-off.test.ts` keeps `rescue.test.ts` about rescue.

## Done when

- [ ] Discriminators and `ERR.SandboxOnly = 6020` match sha256 and the prototype; `sandboxSetPriceIx` encodes the
      price LE with the 4 keys in order; `mockPricePda` uses seeds `["mock_price", reserve]`. (`tests/unit/program-sdk.test.ts`)
- [ ] Sandbox build loaded and identified as such (differs from `talos.so`, set-price succeeds). (`tests/program/sandbox.test.ts`)
- [ ] On devnet fixtures: reserve on devnet USDC, deposit 100; a stranger can't set the price (`NotOwnerOrKeeper`);
      keeper sets 80 and rescue fails `AlarmNotCrossed`. (`tests/program/sandbox.test.ts`)
- [ ] Crash to 65, rescue 20 succeeds through Circle's devnet CCTP; vault 100 -> 80; the burn's MessageSent event
      names the TESTNET forwarder and carries the HyperCore hook with the owner's HL address. (`tests/program/sandbox.test.ts`)
- [ ] Limits still apply: a fresh price 5 s later hits `Cooldown`; 61 s later the mock price is `StalePrice`;
      another reserve's MockPrice is refused with `InvalidPriceAccount`. (`tests/program/sandbox.test.ts`)
- [ ] Mainnet build: `sandbox_set_price` fails `SandboxOnly`; a program-owned account with a valid MockPrice for this
      reserve, passed as the price, makes rescue fail `InvalidPriceAccount`. (`tests/program/sandbox-off.test.ts`)
- [ ] Existing suites still pass unchanged (error codes 6000–6019 unmoved). (`tests/program/*.test.ts`)
- [ ] `npm run build:sandbox` leaves both `target/deploy/talos_sandbox.so` and a mainnet `talos.so`.
- [ ] `docs/sandbox.md` says what the sandbox is, what is real vs mocked, why it can't exist on mainnet, how to build.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `lint:rust` (now including the `sandbox` feature clippy), `test:program` (after
`npm run build:sandbox`, which leaves both binaries), and `cargo test --lib` in `programs/talos`. No verifier: the
sandbox is never deployed by this PR and nothing touches devnet or mainnet.

## Risks and open questions

- Switching cargo features makes the second `anchor build` recompile the crate; slow on `/mnt/c` but correct. If the
  last step fails, `talos.so` may be the sandbox build; the `sandbox-off` suite catches that (expects 6020).
- `init_if_needed` lets the signer pay rent for the MockPrice; fine on devnet, and unreachable on mainnet.
- LiteSVM's devnet fixtures are a snapshot (`tests/fixtures/devnet/fetched-at.txt`); Circle devnet upgrades could
  diverge from the deployed path. Re-run `npm run fetch:fixtures:devnet` before the deploy (B-15).

## Plan

Port from `margin-reserve` (`programs/margin_reserve/src/{lib,state,errors}.rs`, `sdk/src/program.ts`,
`tests/sandbox.ts`, the "sandbox is off" block of `tests/run.ts`, README build line). About 330 new lines, most of
them tests.

### Steps

1. **Error** (`programs/talos/src/errors.rs`, +2): `SandboxOnly` appended after the last variant (6020), with the
   prototype's message.
2. **State** (`programs/talos/src/state.rs`, +12): `MockPrice { reserve, price_e8, publish_time }` (`#[account]`,
   `InitSpace`) with a doc line on why it exists, and `MOCK_PRICE_SEED = b"mock_price"`.
3. **Program** (`programs/talos/src/lib.rs`, +40): `sandbox_set_price(price_e8)` handler (cfg check first, then
   `InvalidPrice`, then `NotOwnerOrKeeper`; writes reserve, price, `Clock` time); `SandboxSetPrice` accounts in
   prototype order (signer mut, reserve, mock_price `init_if_needed`, system_program); `read_rescue_price(acc,
reserve, feed_id)` with the `#[cfg(feature = "sandbox")]` MockPrice branch and `let _ = reserve;`; update the
   call site in `rescue` to pass `&ctx.accounts.reserve.key()`. Check `anchor-lang` has `init-if-needed` enabled in
   `programs/talos/Cargo.toml` (add the feature if not; the prototype needed it).
4. **Build script** (`package.json`, +2): `build:sandbox` as in the PRD; `lint:rust` appends
   `&& cargo clippy --all-targets --features sandbox -- -D warnings`.
5. **Build and check** (WSL): `npm run build:sandbox`, `npm run lint:rust`, `cargo test --lib` in
   `programs/talos`. Confirm the IDL's `sandbox_set_price` and `MockPrice` discriminators equal
   [164,0,222,45,126,71,10,233] and [2,6,235,132,88,250,211,139], and `SandboxOnly` is 6020.
6. **SDK** (`sdk/src/program.ts`, +20): `ERR.SandboxOnly = 6020`, `DISC.sandboxSetPrice`, `DISC.mockPriceAccount`,
   `mockPricePda(reserve, programId?)`, `sandboxSetPriceIx({ signer, reserve, priceE8, programId? })` with keys
   signer (w,s), reserve, mock (w), system program.
7. **Testnet forwarder** (`sdk/src/cctp.ts`, +2): `CCTP_FORWARDER_TESTNET = "0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2"`
   next to the mainnet one, same Circle link (matches `constants.rs` under `devnet`).
8. **SDK unit tests** (`tests/unit/program-sdk.test.ts`, +25): add `sandbox_set_price` (u64 arg) to the
   discriminator table and `account:MockPrice` to the account check; `ERR.SandboxOnly === 6020` and still last;
   `sandboxSetPriceIx` data = disc | price LE, 4 keys in order with flags; `mockPricePda` = seeds
   `["mock_price", reserve]`.
9. **Helper** (`tests/helpers/svm.ts`, +1): `TALOS_SANDBOX_SO = target/deploy/talos_sandbox.so`. The existing
   `readProgram` already throws on a missing file; extend its message to name `npm run build:sandbox`.
10. **Sandbox suite** (`tests/program/sandbox.test.ts`, new, ~140): `createSvm({ network: "devnet", programSo:
TALOS_SANDBOX_SO })`, devnet USDC from `USDC_MINT.devnet`, prototype params (alarm 70, tolerance 50 bps, age
    60 s, 50 per rescue, 80 per hour, cooldown 30 s, fee cap 0.5). One ordered test for the sequence (state carries
    over, as in the prototype), plus separate guard tests.
11. **Sandbox-off suite** (`tests/program/sandbox-off.test.ts`, new, ~60): mainnet fixtures, `talos.so`.
12. **Docs** (`docs/sandbox.md`, new, ~45; `docs/program.md`, +6): rows for `sandbox_set_price`, `MockPrice`
    (56 bytes, PDA `["mock_price", reserve]`) and `SandboxOnly`; the rescue `price_update` row notes the sandbox
    branch. Link `docs/sandbox.md` from `docs/program.md`.
13. **Checks** (WSL): `npm run build:sandbox`, then `npm run check` and `cargo test --lib`. Marketing hand-off line
    in `../tasks/marketing/07-from-the-build.md` (sandbox rescue proven on Circle's devnet CCTP in LiteSVM).

### Tests (one per Done-when item, plus the guards)

| Done when                    | Test                                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| discriminators, ERR, encoder | unit: sha256 table incl. `sandbox_set_price` and `account:MockPrice`; `ERR.SandboxOnly === 6020`; ix data and 4 keys; PDA seeds                                                       |
| sandbox build identified     | sandbox: loaded bytes differ from `talos.so` (sha256 compare, fails if `talos.so` missing too); first keeper set-price is ok (not 6020)                                               |
| stranger / calm price        | sandbox: init reserve on devnet USDC, deposit 100; stranger set-price → `NotOwnerOrKeeper`; keeper sets 80 → rescue `AlarmNotCrossed`                                                 |
| crash and rescue             | sandbox: keeper sets 65; rescue 20 ok; vault 80; MessageSent data contains `evmToPubkey(CCTP_FORWARDER_TESTNET)` and `encodeHyperCoreHook(HL)`, and not the mainnet forwarder         |
| limits still apply           | sandbox: +5 s, set 64 → rescue `Cooldown`; +61 s → `StalePrice`; second owner's reserve + its mock passed as price → `InvalidPriceAccount`                                            |
| mainnet build is off         | sandbox-off: set-price → `SandboxOnly` (6020, also proves the binary is mainnet); hand-written program-owned MockPrice for this reserve, past cooldown → rescue `InvalidPriceAccount` |
| existing suites unchanged    | `tests/program/{harness,owner,rescue,sweep-receive}.test.ts` untouched and passing                                                                                                    |
| build leaves both binaries   | sandbox + sandbox-off together: each asserts which build it loaded, so a swapped or stale `.so` fails                                                                                 |
| docs                         | review of `docs/sandbox.md` against the four required points                                                                                                                          |

Extra guards: `sandbox_set_price(0)` → `InvalidPrice` (sandbox); owner (not only keeper) can set the price
(sandbox); a re-set overwrites the same PDA without re-init (covered by the 80 → 65 → 64 sequence).

### Independence

- Steps 1–3 are one unit (program); step 4 can be written alongside. Step 5 needs 1–4.
- Steps 6–8 (SDK + unit tests) are independent of the program build and can go in parallel with 1–5.
- Steps 9–11 need 6 and 7 to compile and 5 to run. Step 12 is independent and can be written any time.
- Step 13 last.
