# CCTP V2: Solana to HyperCore

How Talos moves backup USDC from Solana into a trader's HyperCore perps balance. Code: [`sdk/src/cctp.ts`](../sdk/src/cctp.ts).
Tests: [`tests/unit/cctp.test.ts`](../tests/unit/cctp.test.ts), pinned against real mainnet transfers in
[`tests/fixtures/cctp/mainnet-burns.json`](../tests/fixtures/cctp/mainnet-burns.json).

## The route

1. **Solana burn.** One `depositForBurnWithHook` instruction on Circle's TokenMessengerMinterV2 burns the USDC,
   addressed to domain 19 (HyperEVM) with fast finality.
2. **Attestation.** Circle's Iris API signs the message within seconds (fast transfer).
3. **HyperEVM mint.** Circle mints the USDC to the CctpForwarder (`0xb21D…5757`), which is both `mint_recipient`
   and `destination_caller`, so nobody else can relay it.
4. **Forward to HyperCore.** The forwarder reads the hook and credits the 20-byte recipient's perps (or spot) balance,
   keeping its forward fee.

Sources: [Solana to HyperCore how-to](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore),
[forwarding service](https://developers.circle.com/cctp/concepts/forwarding-service),
[HyperCore contract addresses](https://developers.circle.com/cctp/references/hypercore-contract-addresses),
[Solana programs](https://developers.circle.com/cctp/solana-programs),
[domains](https://developers.circle.com/cctp/supported-domains),
[IDL (`token_messenger_minter_v2`)](https://github.com/circlefin/solana-cctp-contracts/blob/master/examples/target/idl/token_messenger_minter_v2.json).

## Instruction data (little-endian)

| Offset | Size | Field                  | Value                                             |
| ------ | ---- | ---------------------- | ------------------------------------------------- |
| 0      | 8    | discriminator          | sha256("global:deposit_for_burn_with_hook")[0..8] |
| 8      | 8    | amount u64             | USDC base units (6 decimals)                      |
| 16     | 4    | destination_domain u32 | 19 (HyperEVM)                                     |
| 20     | 32   | mint_recipient         | forwarder `0xb21D…5757`, left-padded to 32 bytes  |
| 52     | 32   | destination_caller     | same forwarder                                    |
| 84     | 8    | max_fee u64            | see the rule below                                |
| 92     | 4    | min_finality u32       | 1000 (fast)                                       |
| 96     | 4    | hook length u32        | 56                                                |
| 100    | 56   | hook                   | below                                             |

## Hook (56 bytes, big-endian)

| Hook offset | Data offset | Size | Field          | Value                          |
| ----------- | ----------- | ---- | -------------- | ------------------------------ |
| 0           | 100         | 24   | magic          | `"cctp-forward"`, zero-padded  |
| 24          | 124         | 4    | version u32    | 0                              |
| 28          | 128         | 4    | length u32     | 24 (the bytes that follow)     |
| 32          | 132         | 20   | recipient      | HyperCore address              |
| 52          | 152         | 4    | destinationDex | 0 = perps, `0xFFFFFFFF` = spot |

## Accounts (IDL order)

| #   | Account                       | Flags            | #   | Account                        | Flags            |
| --- | ----------------------------- | ---------------- | --- | ------------------------------ | ---------------- |
| 0   | owner                         | signer           | 9   | local_token (`mint`)           | writable         |
| 1   | event_rent_payer              | signer, writable | 10  | burn_token_mint (USDC)         | writable         |
| 2   | sender_authority_pda          |                  | 11  | message_sent_event_data        | signer, writable |
| 3   | burn_token_account            | writable         | 12  | message_transmitter_program    |                  |
| 4   | denylist_account (`owner`)    |                  | 13  | token_messenger_minter_program |                  |
| 5   | message_transmitter           | writable         | 14  | token_program                  |                  |
| 6   | token_messenger               |                  | 15  | system_program                 |                  |
| 7   | remote_token_messenger (`19`) |                  | 16  | event_authority                |                  |
| 8   | token_minter                  |                  | 17  | program (TMM again)            |                  |

PDA seeds are in `cctpPdas`. #11 is a fresh keypair per transfer; its ~0.003 SOL rent is reclaimable after 5 days.

## The maxFee rule and its trap

```
maxFee = ceil((ceil(amount × bps / 10 000) + forwardFee.high) × 1.2)
```

`bps` (`minimumFee`) and `forwardFee.high` come from the Iris fast row (`finalityThreshold: 1000`) of
[`/v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true`](https://developers.circle.com/cctp/concepts/fees),
re-quoted for every transfer. On 2026-11-26 that was 1 bp plus 0.247972 USDC. Integer math only (`maxFeeFor`).

**The trap:** a `maxFee` below the fast fee does not fail. Circle accepts the burn and silently runs it as a
standard transfer (~28 s on Solana) instead of a fast one. For a rescue that is the difference between
topping up margin and being liquidated. One of the real transfers in our fixture (`8zLLxW7Z…`) asks for fast
finality with `maxFee = 0`; Iris reports it executed at
finality 2000 (standard) with `delayReason: insufficient_fee`. `quoteMaxFee` throws when Iris has no fast row or no forward fee, instead of guessing.

## Scripts

```bash
npm run verify:cctp                        # scan recent mainnet transfers (read-only) and rebuild each one
npm run verify:cctp -- <sig> [<sig> ...]   # or check given signatures; --limit, --max-scan, --save <path>
npm run test-transfer                      # build, sign and SIMULATE one transfer (needs .env)
npm run test-transfer -- --send            # really send it: the user runs this, never CI or an agent
npm run watch-credit -- <sig>              # follow Iris, wait for the HyperCore credit, log to docs/rescue-log.jsonl
```

The verifier compares the data bytes and all accounts except #11. It skips transfers made through a CPI, other
routes, and transaction versions web3.js 1.x cannot read, and counts each. Result on 2026-11-26: **6/6 MATCH**
(43 transactions scanned).
