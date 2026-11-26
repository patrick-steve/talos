# F-02: CCTP V2 Solana to HyperCore encoding

**Task:** B-04 (code side) in tasks/01-implementation.md · **Depends on:** F-00 · **PR:** <#, filled at ship>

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
