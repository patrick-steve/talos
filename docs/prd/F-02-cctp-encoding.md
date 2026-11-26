# F-02: CCTP V2 Solana to HyperCore encoding

**Task:** B-04 (code side) in tasks/01-implementation.md · **Depends on:** F-00 · **PR:** [#5](https://github.com/patrick-steve/talos/pull/5)

## What it is

The SDK module that builds Circle's CCTP V2 `depositForBurnWithHook` instruction so USDC burned on Solana is minted
on HyperEVM and forwarded by Circle's CctpForwarder straight into a trader's HyperCore perps balance, using the
fast (~seconds) path. It ships with a read-only verifier that rebuilds real mainnet Solana to HyperCore transfers
with our code and checks every byte and account matches, and a dry-run-by-default script for the user's first ~$10
transfer plus a watcher that times the credit landing on HyperCore.

## Why the system needs it

Every rescue (F-05) and the sweep back (F-06) depend on this encoding. A wrong hook byte sends USDC to the wrong
place or strands it; a `maxFee` that is too low does not fail, Circle silently downgrades to a standard transfer
(~28 s instead of seconds), which is the difference between a rescue and a liquidation. The verifier is the
judge-facing proof that we speak Circle's format exactly, before any program code CPIs into it.

## Scope

**In:**

- `sdk/src/cctp.ts`: named, sourced constants (program IDs, USDC mint, domains 5/19, forwarder, Iris URL, fast
  finality 1000, perps dex 0, instruction discriminator), `cctpPdas`, `evmToPubkey`, `encodeHyperCoreHook`,
  pure `maxFeeFor(amount, bps, forwardFeeHigh)`, I/O `quoteMaxFee` (Iris), `buildDepositForBurnWithHook`.
- `scripts/src/verify-cctp.ts` + `npm run verify:cctp`: given signatures, or with none, scans recent
  TokenMessengerMinterV2 signatures (read-only, throttled) for up to N 56-byte HyperCore hooks; prints MATCH/DIFF.
- `scripts/src/test-transfer.ts` (simulate only unless `--send`) and `scripts/src/watch-credit.ts`, with
  `npm run test-transfer` / `npm run watch-credit`; `.env.example` documents their variables.
- `tests/fixtures/cctp/mainnet-burns.json`: a few real mainnet signatures with their instruction data hex and
  account list, captured once by the verifier, so the unit test needs no network.
- `tests/unit/cctp.test.ts`, `docs/cctp.md`.
- `tests/helpers/addresses.ts` re-exports the CCTP IDs and mint from `sdk/src/cctp.ts` so there is one source.

**Out (and where it goes instead):**

- The ~$10 mainnet run itself: the user's (B-04). This PR never runs `--send`.
- Program-side CPI and the on-chain hook/maxFee guards: F-05 (`rescue`).
- HyperCore to Solana receive, sweep relay and receive verifier: F-06.
- Devnet / testnet forwarder constants for the sandbox build: B-28 follow-up.

## Design

Ported from `margin-reserve/sdk/src/cctp.ts` and `scripts/src/{verify-against-chain,test-transfer,watch-credit}.ts`;
names, byte layout and account order unchanged.

Instruction data (`depositForBurnWithHook`, all LE), from Circle's `token_messenger_minter_v2` IDL
(github.com/circlefin/solana-cctp-contracts):

| Offset | Size | Field                  | Value                                             |
| ------ | ---- | ---------------------- | ------------------------------------------------- |
| 0      | 8    | discriminator          | sha256("global:deposit_for_burn_with_hook")[0..8] |
| 8      | 8    | amount u64             | USDC base units                                   |
| 16     | 4    | destination_domain u32 | 19 (HyperEVM)                                     |
| 20     | 32   | mint_recipient         | forwarder `0xb21D…5757` left-padded to 32         |
| 52     | 32   | destination_caller     | same forwarder                                    |
| 84     | 8    | max_fee u64            | see rule below                                    |
| 92     | 4    | min_finality u32       | 1000 (fast)                                       |
| 96     | 4    | hook length u32        | 56                                                |
| 100    | 56   | hook                   | below                                             |

Hook (56 bytes, BE, per Circle's CctpForwarder HyperCore format): `"cctp-forward"` zero-padded to 24 | version
u32 = 0 | payload length u32 = 24 | 20-byte HyperCore recipient | destinationDex u32 (0 = perps, 0xFFFFFFFF = spot).

Accounts: the 18-entry order from the IDL (owner, payer, sender_authority, burn token account, denylist,
message_transmitter, token_messenger, remote_token_messenger seeded by `"19"`, token_minter, local_token, mint,
fresh MessageSent event keypair, MT, TMM, token program, system program, event_authority, TMM).

maxFee rule (task-list rule 3): `maxFee = ceil((ceil(amount × bps / 10 000) + forwardFeeHigh) × 1.2)`, with `bps`
and `forwardFee.high` from the Iris fast row (`/v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true`),
re-quoted per transfer. Integer math only.

`docs/cctp.md`: the route (Solana burn → Iris attestation → HyperEVM mint → forwarder → HyperCore credit), the
tables above with source links, the maxFee trap, and how to run the verifier.

## Done when

- [ ] `encodeHyperCoreHook` output equals the hook bytes of a pinned real mainnet transfer
      (`tests/unit/cctp.test.ts`, fixture `tests/fixtures/cctp/mainnet-burns.json`).
- [ ] `buildDepositForBurnWithHook` rebuilt from each pinned transfer's params gives identical data and all 18
      accounts except the event account (`tests/unit/cctp.test.ts`).
- [ ] Discriminator equals `sha256("global:deposit_for_burn_with_hook")[0..8]` (`tests/unit/cctp.test.ts`).
- [ ] `maxFeeFor` edge cases: amount 0, 1 base unit (ceil gives 1), exact multiple of 10 000, fractional bps,
      zero forward fee, large amount without overflow (`tests/unit/cctp.test.ts`).
- [ ] `evmToPubkey` and `encodeHyperCoreHook` left-pad correctly, accept mixed case, reject bad length / non-hex
      (`tests/unit/cctp.test.ts`).
- [ ] `npm run verify:cctp` against mainnet reports MATCH for every HyperCore burn checked (at least 5), and the
      count is in the PR body and `tasks/marketing/07-from-the-build.md`.
- [ ] `test-transfer` exits after simulation without `--send` (code review; never run with `--send`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`; `test:program` and `lint:rust` must still pass (no Rust change). Feature
check: `npm run verify:cctp` against mainnet (read-only), MATCH count reported.

## Risks and open questions

- The prototype's six verified signatures were not saved; the verifier's scan mode finds fresh ones. Public RPC
  rate limits: scan is throttled and capped; `SOLANA_RPC_URL` can point at a keyed RPC.
- Transfers sent via a CPI (not a top-level TMM instruction) are skipped, not counted as matches.
- Iris fee response shape (`forwardFee.high` vs a number) is handled; if Circle changes it, `quoteMaxFee` throws
  rather than guessing a low fee.
- No documented refund path if Circle's forward fails; `watch-credit` logs `forwardState` so it is visible.

## Plan

Ordered steps. Steps 2, 3, 4 and 7 are independent of each other once step 1 is in. Step 5 needs step 2. Step 6
needs step 5's fixture. Step 8 needs all of them.

1. **SDK module** `sdk/src/cctp.ts` (~150 lines, port of the prototype's 133).
   - Named constants, each with a source link: `TOKEN_MESSENGER_MINTER_V2`, `MESSAGE_TRANSMITTER_V2`,
     `USDC_MINT_MAINNET`, `SOLANA_DOMAIN = 5`, `HYPEREVM_DOMAIN = 19`, `CCTP_FORWARDER_MAINNET`, `IRIS_MAINNET`,
     `FAST_FINALITY = 1000`, `PERPS_DEX = 0`, `SPOT_DEX = 0xffffffff`, `HOOK_MAGIC = "cctp-forward"`,
     `HOOK_LENGTH = 56`, `DEPOSIT_FOR_BURN_WITH_HOOK_DISC` (the same 8 bytes as the prototype).
   - Ported unchanged: `cctpPdas`, `evmToPubkey`, `encodeHyperCoreHook` and `buildDepositForBurnWithHook`. The
     data layout and the 18-account order are kept. One shared `evmHex(addr)` check replaces the two copies of the
     regex.
   - Split the prototype's `quoteMaxFee` in two:
     - A pure `maxFeeFor(amount: bigint, bps: number, forwardFeeHigh: bigint): bigint`. It converts bps to
       centi-bps with `Math.round(bps * 100)`, then uses the integer ceil math from the PRD.
     - The I/O `quoteMaxFee(amount, iris?)`. It parses the Iris fast row with a typed `IrisFeeRow` (no `any`) and
       throws if the row or `forwardFee` is missing.
   - Add a pure `decodeDepositForBurnWithHook(data)` that returns `{ amount, destinationDomain, mintRecipient,
destinationCaller, maxFee, minFinality, hook }`. It throws on a wrong discriminator or short data. The
     verifier and the unit test both use it, and F-05's guard tests will too.
2. **Verifier** `scripts/src/verify-cctp.ts` (~90 lines), plus `"verify:cctp": "tsx scripts/src/verify-cctp.ts"`.
   - Given signatures as arguments, it checks those.
   - Given none, it scans `getSignaturesForAddress(TMM)` pages newest first, with one `getTransaction` every
     250 ms. `--limit` (default 6) caps the matches and `--max-scan` (default 300) caps the transactions read.
   - For each top-level TMM instruction with a 56-byte hook, it decodes the data and rebuilds the instruction
     with `buildDepositForBurnWithHook`. It then compares the data bytes and the 18 accounts, leaving out #11
     (the event account).
   - It prints `MATCH` or `DIFF` per transfer and a final `N/M MATCH` line. It exits 1 on any DIFF or on zero
     matches. CPI'd transfers and non-HyperCore hooks are skipped and counted separately.
   - `--save <path>` writes the matched transfers as `{ signature, slot, data (hex), accounts (base58[]) }[]`.
3. **First-transfer scripts** (~55 lines each), plus `"test-transfer"` and `"watch-credit"` npm scripts.
   - `scripts/src/test-transfer.ts`, ported from the prototype:
     - It builds, signs and simulates the transfer.
     - `SEND` is set by `argv.includes("--send")`. `sendRawTransaction` is only reachable after
       `if (!SEND) process.exit(0)`.
     - It keeps the prototype's guards: the amount must be over 0 and at most 50 USDC, and `HL_RECIPIENT` must not
       be the zero address.
     - It fails clearly if `SOLANA_KEYPAIR_PATH` is unset.
     - Never run it with `--send`.
   - `scripts/src/watch-credit.ts`, ported from the prototype:
     - It polls Iris `/v2/messages`, then HyperCore `userNonFundingLedgerUpdates`.
     - It uses small typed shapes for the fields it reads instead of `any`.
     - It logs `forwardState` and `delayReason`, and appends one line to `docs/rescue-log.jsonl`.
   - `.env.example` already has `SOLANA_RPC_URL`, `SOLANA_KEYPAIR_PATH`, `HL_RECIPIENT` and `AMOUNT_USDC`. Only the
     comments change: they say which script reads each one, and that `SOLANA_RPC_URL` can point at a keyed RPC for
     the scan.
4. **One source for the IDs** in `tests/helpers/addresses.ts` (~5 lines changed).
   - `TMM_V2`, `MT_V2` and `USDC_MINT.mainnet` are re-exported from `sdk/src/cctp.ts`. The devnet mint and
     `PROGRAM_ID` stay.
   - Its importers (`svm.ts`, `fetch-fixtures.ts`, `harness.test.ts`, `fixtures.test.ts`) are unchanged.
   - Add `node_modules` to `.gitignore` so the WSL symlink stops showing as untracked.
5. **Run the verifier once** (read-only, mainnet).
   - Command: `npm run verify:cctp -- --limit 6 --save tests/fixtures/cctp/mainnet-burns.json`.
   - Keep 3 to 6 matched transfers in the fixture, with at least two different recipients and amounts.
   - Record the `N/M MATCH` line for the PR body and for `../tasks/marketing/07-from-the-build.md`.
   - The fixture is JSON, so `.gitignore` allows it.
6. **Unit tests** `tests/unit/cctp.test.ts` (~120 lines, no network), with one test per Done-when item plus the
   guards:
   1. **Hook bytes.** For each fixture transfer, `encodeHyperCoreHook(recipient, dex)` equals bytes 100..156 of
      its data. The magic, version 0, length 24 and dex fields sit at the documented offsets.
   2. **Full rebuild.** For each fixture transfer, `buildDepositForBurnWithHook` gets the decoded params and the
      real owner, payer, burn account and mint. It must give identical `data` and 18 keys. Every key except #11
      must equal the real accounts. The test also checks the signer and writable flags on the owner, payer, burn
      account and event account.
   3. **Discriminator.** `DEPOSIT_FOR_BURN_WITH_HOOK_DISC` equals `sha256("global:deposit_for_burn_with_hook")[0..8]`
      (node:crypto).
   4. **`maxFeeFor` edge cases:**
      - amount 0 with forward fee 0 gives 0;
      - amount 0 with forward fee F gives `ceil(1.2F)`;
      - 1 base unit at 1 bp gives a protocol fee of 1, so `ceil((1 + F) × 1.2)`;
      - 10 000 at 1 bp gives exactly 1, with no ceil bump;
      - fractional 0.5 bp;
      - zero forward fee;
      - 10^15 base units, which must equal the hand-computed BigInt.
   5. **Input checks.**
      - `evmToPubkey` left-pads 12 zero bytes, and mixed case gives the same result as lower case.
      - It rejects 39 or 41 hex characters, non-hex input and an empty value.
      - `encodeHyperCoreHook` makes the same checks and writes `SPOT_DEX` as `ff ff ff ff`.
   6. **Decode guards.** `decodeDepositForBurnWithHook` throws on a wrong discriminator and on truncated data, and
      round-trips our own builder's output.
   7. **`--send` guard.** A static source check on `scripts/src/test-transfer.ts`: `sendRawTransaction` appears
      only after the `if (!SEND)` exit, and `SEND` is derived only from `--send`. The script itself is never
      executed.
7. **Docs** `docs/cctp.md` (~90 lines), linked from `README.md` in one line. It covers:
   - the route (Solana burn → Iris attestation → HyperEVM mint → CctpForwarder → HyperCore credit);
   - the instruction-data and hook tables from this PRD, linked to Circle's IDL, CCTP docs and forwarder docs;
   - the 18-account list;
   - the maxFee rule and its trap (too low does not fail, it becomes a ~28 s standard transfer);
   - how to run `verify:cctp`, `test-transfer` (dry run) and `watch-credit`.
8. **Checks and marketing.**
   - In WSL, run `npm run lint`, `typecheck` and `test:unit`, plus `test:program` and `lint:rust`, which should
     still pass.
   - Add the MATCH count line to `../tasks/marketing/07-from-the-build.md`.

**Files to create:**

- `sdk/src/cctp.ts`
- `scripts/src/verify-cctp.ts`
- `scripts/src/test-transfer.ts`
- `scripts/src/watch-credit.ts`
- `tests/unit/cctp.test.ts`
- `tests/fixtures/cctp/mainnet-burns.json`
- `docs/cctp.md`

**Files to change:**

- `package.json` (3 scripts)
- `tests/helpers/addresses.ts`
- `.env.example` (comments)
- `.gitignore` (`node_modules`)
- `README.md` (1 link)

That comes to roughly 450 new lines of TS and about 90 lines of docs.
