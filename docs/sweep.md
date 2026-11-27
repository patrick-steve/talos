# Sweep back: HyperCore to Solana

When the trader closes the position, what is left in their HyperCore perps balance goes back to Solana: to their
wallet, or into their Talos vault to refill the reserve. Code: [`sdk/src/sweep.ts`](../sdk/src/sweep.ts) (the action
builder is in [`sdk/src/sweep-action.ts`](../sdk/src/sweep-action.ts), browser-safe),
[`scripts/src/sweep.ts`](../scripts/src/sweep.ts), and [`/dashboard`](prd/F-37-dashboard.md) (`app/src/hl/sweep.ts`),
where the trader signs it in their own wallet. Tests: [`tests/unit/sweep.test.ts`](../tests/unit/sweep.test.ts),
pinned against real mainnet receives in
[`tests/fixtures/cctp/mainnet-receives.json`](../tests/fixtures/cctp/mainnet-receives.json), and
[`tests/program/sweep-receive.test.ts`](../tests/program/sweep-receive.test.ts), which runs our relay through
Circle's real programs in LiteSVM.

## Why the trader signs it

The keeper holds an agent key, which can trade and add margin but cannot sign user-signed actions such as
withdrawals. So the sweep is always signed by the trader's own key. That is the security story: the keeper can add,
never take.

## The route

1. **Sign.** The trader signs `sendToEvmWithData` with `destinationChainId` 5, the destination USDC ATA in base58,
   and the 57-byte createATA hook in `data`. `sweepActionParams({ owner, amountUsdc })` builds it.
2. **Burn.** HyperCore moves the USDC to HyperEVM and Circle's TokenMessengerV2 burns it toward Solana. The message
   names the ATA as `mintRecipient` and a zero `destinationCaller`, so anyone may finish it.
3. **Attest.** Circle's Iris API signs the message (`irisMessages(txHash)`).
4. **Receive.** `MessageTransmitterV2.receive_message` on Solana mints the USDC into the ATA. It can only mint to
   the account the burn names.

Normally a relayer submits step 4 (Circle runs one): every mainnet receive we checked was submitted by a relayer, not the
trader. Our relay is the fallback.
`npm run sweep -- --relay <tx> --send` waits 45 s for a relayer, then submits the receive only if the
used-nonce PDA is still missing. The used-nonce PDA makes the relay idempotent, and a replay fails on chain. The
relay creates the destination ATA only when the message carries our createATA hook; for a burn without it the
`mintRecipient` token account must already exist.

`--to reserve` refuses unless the reserve for that `--hl` is already open. `init_reserve` creates the vault with
`init`, which fails if the ATA exists, so a sweep into an unopened reserve would leave the USDC in an ATA that no
instruction can sign for.

Sources: Circle's guide "Withdraw USDC from HyperCore to Solana" (https://developers.circle.com/cctp),
[Solana programs](https://developers.circle.com/cctp/solana-programs),
[domains](https://developers.circle.com/cctp/supported-domains),
[`MessageV2.sol` and `BurnMessageV2.sol`](https://github.com/circlefin/evm-cctp-contracts/tree/master/src/messages/v2),
[`message_transmitter_v2` IDL](https://github.com/circlefin/solana-cctp-contracts).

## Message layout (big-endian)

| Message offset | Size | Field                     | Body offset (from 148) | Size | Field           |
| -------------- | ---- | ------------------------- | ---------------------- | ---- | --------------- |
| 0              | 4    | version                   | 0                      | 4    | version         |
| 4              | 4    | sourceDomain (19)         | 4                      | 32   | burnToken       |
| 8              | 4    | destinationDomain (5)     | 36                     | 32   | mintRecipient   |
| 12             | 32   | nonce                     | 68                     | 32   | amount u256     |
| 44             | 32   | sender                    | 100                    | 32   | messageSender   |
| 76             | 32   | recipient (TMM)           | 132                    | 32   | maxFee          |
| 108            | 32   | destinationCaller (zero)  | 164                    | 32   | feeExecuted     |
| 140            | 4    | minFinalityThreshold      | 196                    | 32   | expirationBlock |
| 144            | 4    | finalityThresholdExecuted | 228                    | ...  | hookData        |
| 148            | ...  | messageBody               |                        |      |                 |

`receive_message` data is `sha256("global:receive_message")[0..8]`, then a u32 LE length and the message, then a u32
LE length and the attestation. Its 20 accounts are 9 for the transmitter (payer, caller, authority PDA, state,
used-nonce PDA, TMM, system program, event authority, MT) and 11 that TokenMessengerMinterV2 reads (token messenger,
remote token messenger `"19"`, token minter, local token, token pair `"19"` + burnToken, the fee recipient's ATA,
mintRecipient, custody, token program, event authority, TMM). The fee recipient is read from TokenMessenger data at
offset 109 (8 + 32·3 + 4 + 1).

## Hook

The trader signs 57 bytes: `"cctp-forward"` zero-padded to 24, then `0x01` (create the ATA), then the 32-byte
token-account owner. HyperCore prepends its own 60 bytes, so the message carries 117. The destination is
`getAssociatedTokenAddressSync(USDC, owner, true)`, so the owner can be a wallet or the reserve PDA (refill).

## Fees

- **Circle:** `feeExecuted` from the message, minted to the fee recipient (0.5 USDC on the HyperCore withdrawals we
  checked; the test's fast refill uses 0.05).
- **Our relay:** Solana tx fees, one ATA rent if the ATA is new, and a lookup table the first time (`SWEEP_LUT`
  reuses it). A legacy tx is too big for the receive.
- **HyperCore:** its own withdrawal fee, charged on the HyperCore side.

## Commands

```bash
npm run sweep -- 25                         # dry run: prints the action and destination ATA, sends nothing
npm run sweep -- 25 --to reserve --hl 0x.. --coin SOL  # dry run of a refill into the reserve vault
npm run verify:receive                      # read-only: rebuild recent mainnet HyperEVM receives
```

`--send` signs the withdrawal with `HL_MAIN_PRIVATE_KEY` and finishes the Solana side. It moves real funds.

## What the verifier proves

`npm run verify:receive` reads real mainnet `receive_message` transactions from domain 19, rebuilds each with
`buildReceiveMessage`, and compares the data and all 20 accounts except #1 (the caller). The message and
attestation come from the real data, so the data check pins the discriminator and framing; the accounts are the
independent evidence. Result: **5/5 MATCH**:
three HyperCore withdrawals with the 117-byte hook (including `4QAgre…`, whose hook pins `solanaAtaHook`) and two plain
HyperEVM transfers without a hook.
