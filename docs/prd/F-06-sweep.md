# F-06: Sweep back HyperCore to Solana

**Task:** B-26 in tasks/01-implementation.md · **Depends on:** F-01 (`reservePda`, `vaultAta`), F-02 (`cctp.ts`) ·
**PR:** <#, filled at ship>

## What it is

When the trader closes their position, what is left in their HyperCore perps balance goes back to Solana. The trader
signs one HyperCore withdrawal (`sendToEvmWithData`). Circle burns the USDC on HyperEVM toward Solana (domain 5), and
then someone submits `MessageTransmitterV2.receive_message` on Solana to mint it into the trader's USDC account, or
into their Talos vault if they want to refill the reserve. Circle's own relayer normally does that step. Our relay is
the fallback, and a read-only verifier shows that our relay instruction is byte-for-byte what real mainnet
withdrawals use.

## Why the system needs it

Without it, rescue margin is a one-way trip: the money reaches HyperCore and has no documented way back. The agent
key cannot withdraw, so the sweep is always signed by the trader. That is the security story ("the keeper can add,
never take"), and the route has to be shown to work. Users: the trader (CLI now, app later), the judge (verifier
and tests).

## Scope

**In:**

- `sdk/src/sweep.ts`, ported from `margin-reserve/sdk/src/sweep.ts`: `MSG`/`BURN` offset constants, `decodeMessage`,
  `usedNoncePda`, `feeRecipientFrom`, `buildReceiveMessage` (refuses a message whose recipient is not TMM or whose
  destination is not domain 5), `solanaAtaHook`, `sweepActionParams`, `irisMessages`, `hyperEvmHead`,
  `findHyperEvmBurn` (eth_getLogs in 50-block steps with exponential backoff on 429/-32005). It imports the program
  IDs, domains, Iris URL and mint from `cctp.ts` and `program.ts` instead of redefining them. Typed response shapes
  replace the prototype's `any`.
- `scripts/src/sweep.ts` + `npm run sweep`: `<amount> [--to wallet|reserve --hl 0x..] [--testnet] [--send]`,
  `--relay <hyperevm tx> [--relay-now]`. It is a dry run unless `--send` is given. Never run it with `--send`.
- `scripts/src/verify-receive.ts` + `npm run verify:receive`. Like `verify:cctp`, it checks the signatures it is
  given, or with none it scans recent MessageTransmitterV2 signatures (read-only, throttled) for receives from
  domain 19. That folds the prototype's `find-receives.ts` into the verifier, so no separate script is needed.
  `--save` writes `tests/fixtures/cctp/mainnet-receives.json`.
- `tests/unit/sweep.test.ts`, `tests/program/sweep-receive.test.ts`, `docs/sweep.md`, and a one-line link from
  `README.md`.
- The fixtures are already done: `tests/fetch-fixtures.ts` on main fetches `token_pair_19_usdc`, `custody_usdc`
  and `mt_authority_tmm`, and the first two are in `tests/fixtures/mainnet`. `mt_authority_tmm` is a PDA with no
  account behind it, which the fetcher logs as fine. No change is needed here.

**Out (and where it goes instead):**

- A live mainnet sweep: the user runs it (needs a funded HyperCore account, B-26 live run).
- Detecting that the position closed and prompting the trader: keeper F-08 and the app (B-30 to B-32).
- `sweepActionParams` in the public SDK surface: F-10 (it re-exports from `sdk/src/sweep.ts`).
- A `sweep` subcommand in the owner CLI: F-13 (it calls this script's functions).
- Any program (Rust) change: none. The sweep uses Circle's programs only.

## Design

Message layout for CCTP V2, from circlefin/evm-cctp-contracts `src/messages/v2/MessageV2.sol` and
`BurnMessageV2.sol`. All values are BE.

| Message offset | Size | Field                  | Burn-body offset (from 148) | Size | Field           |
| -------------- | ---- | ---------------------- | --------------------------- | ---- | --------------- |
| 0              | 4    | version                | 0                           | 4    | version         |
| 4              | 4    | sourceDomain (19)      | 4                           | 32   | burnToken       |
| 8              | 4    | destinationDomain (5)  | 36                          | 32   | mintRecipient   |
| 12             | 32   | nonce                  | 68                          | 32   | amount u256     |
| 44             | 32   | sender                 | 100                         | 32   | messageSender   |
| 76             | 32   | recipient (TMM)        | 132                         | 32   | maxFee          |
| 108            | 32   | destinationCaller (0)  | 164                         | 32   | feeExecuted     |
| 140 / 144      | 4/4  | minFinality / executed | 196                         | 32   | expirationBlock |
| 148            | ...  | messageBody            | 228                         | ...  | hookData        |

- **`receive_message`**, from the `message_transmitter_v2` IDL in circlefin/solana-cctp-contracts. Data is
  `sha256("global:receive_message")[0..8]`, then u32 LE length + message, then u32 LE length + attestation.
  There are 9 transmitter accounts and 11 remaining accounts for TMM `handle_receive_*_message`, in the
  prototype's order. Seeds: `used_nonce`+nonce, `token_pair`+"19"+burnToken, `custody`+mint, and the fee
  recipient's ATA. `fee_recipient` sits at TokenMessenger data offset 109 (8 + 32·3 + 4 + 1).
- **Hook.** The trader signs `data` = `"cctp-forward"` zero-padded to 24 bytes, then `0x01` (create ATA), then the
  32-byte token-account owner, 57 bytes in all. HyperCore adds its own 60-byte prefix, so the real message hook is
  117 bytes. The destination is `getAssociatedTokenAddressSync(USDC, owner, true)`, so the owner can be a wallet
  or the reserve PDA. Source: Circle's guide "Withdraw USDC from HyperCore to Solana".
- **Relay.** Circle's relayer gets a 45 s head start. The script polls the used-nonce PDA and only relays if that
  account is still missing. The relay tx needs a v0 tx with a lookup table of Circle's fixed accounts (`SWEEP_LUT`
  reuses one). The used-nonce PDA makes the relay idempotent.
- **Program test.** It uses `createSvm()` with mainnet fixtures. The `message_transmitter` attester list is
  rewritten to one test key (threshold 1), and everything else is Circle's real code and state. Messages are
  signed with viem `sign(keccak256(message))`.
- **Fees.** The fast path charges `feeExecuted` from the message (minted to the fee recipient). The relay costs
  Solana tx fees plus one ATA rent if the ATA is new. HyperCore's own withdrawal fee is shown by the CLI dry run.

**Files after this PR:**

- New: `sdk/src/sweep.ts`, `scripts/src/sweep.ts`, `scripts/src/verify-receive.ts`, `tests/unit/sweep.test.ts`,
  `tests/program/sweep-receive.test.ts`, `tests/fixtures/cctp/mainnet-receives.json`, `docs/sweep.md`.
- Changed: `package.json` (2 scripts), `README.md` (1 link), `.env.example` (`HL_MAIN_PRIVATE_KEY`, `SWEEP_LUT`
  comments).

## Done when

- [ ] `solanaAtaHook(owner)` equals the last 57 bytes of the real 117-byte hook from mainnet receive `4QAgre…`, and
      `sweepActionParams` gives its real ATA `AmRo9H7N…` with domain 5, base58 encoding and the perps source dex
      (`tests/unit/sweep.test.ts`).
- [ ] `decodeMessage` reads the domains, nonce, mintRecipient, amount and feeExecuted at the tabled offsets for
      every pinned receive (`tests/unit/sweep.test.ts`, fixture `mainnet-receives.json`).
- [ ] `buildReceiveMessage` rebuilt from each pinned receive gives identical data and the same 20 accounts,
      except #1, the caller (`tests/unit/sweep.test.ts`).
- [ ] The builder throws for a non-TMM recipient and for destination domain 6 (`tests/unit/sweep.test.ts`).
- [ ] In LiteSVM with Circle's real programs: a receive mints 25 USDC to the trader, and the used-nonce PDA exists
      afterwards (`tests/program/sweep-receive.test.ts`).
- [ ] A replayed message is refused and the balance is unchanged, and a message signed by a non-attester is refused
      (`tests/program/sweep-receive.test.ts`).
- [ ] A fast, unfinalized (1000) sweep refills a Talos reserve vault, minus the fee (10 → 9.95 USDC)
      (`tests/program/sweep-receive.test.ts`).
- [ ] `scripts/src/sweep.ts` can only reach `sendToEvmWithData` and the relay send after the `--send` / `--relay`
      gates (a static source check in `tests/unit/sweep.test.ts`; the script is never run with `--send`).
- [ ] `npm run verify:receive` against mainnet prints `5/5 MATCH` (read-only). The count goes in the PR body and
      in `tasks/marketing/07-from-the-build.md`.

## Checks that gate the PR

`lint`, `typecheck` and `test:unit` gate the PR. `test:program` gates it too: the new suite plus the existing
ones, built with `anchor build --arch v0`. `lint:rust` must still pass, since there is no Rust change. The
feature-specific check is `npm run verify:receive` (read-only mainnet, 5/5 MATCH).

## Risks and open questions

- **No live sweep yet.** HyperCore's `sendToEvmWithData` is not exercised here, only its parameters, which are
  pinned to a real withdrawal. The live run waits on a funded account.
- **Public RPC limits.** HyperEVM `eth_getLogs` is rate-limited, which the backoff and 50-block steps handle.
  The Solana scan is throttled and capped, and `SOLANA_RPC_URL` can point at a keyed RPC.
- **Fixture drift.** If Circle rotates attesters or upgrades MT, the test still swaps in its own attester. A
  re-fetch is only needed if the layout changes, and the attester offset is documented in the test.
- **Large relay tx.** A legacy relay tx is too big. The fallback creates a lookup table, which costs a little SOL
  the first time.
