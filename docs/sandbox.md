# Judge sandbox (devnet only)

A second build of the Talos program, compiled with the `sandbox` cargo feature and meant only for devnet. Anyone can
press "crash" and watch a real Solana devnet rescue burn USDC through Circle CCTP V2 and credit a Hyperliquid testnet
perps balance, without waiting for the market or funding anything.

## How it works

The sandbox build adds one instruction, `sandbox_set_price(price_e8)`. A reserve's owner or keeper uses it to store a
price for **that reserve** in a `MockPrice` account (PDA `["mock_price", reserve]`, 56 bytes: reserve, `price_e8`,
`publish_time` = the Solana clock). A "crash" sets it below the alarm. The keeper then calls the ordinary `rescue`
and passes the `MockPrice` where a Pyth `PriceUpdateV2` would go. The sandbox build reads it only when it is owned by
the program, carries the `MockPrice` discriminator and names this reserve; any other reserve's mock fails with
`InvalidPriceAccount`. The keeper-side crash endpoints are F-12.

## Real vs mocked

| Real                                                                                | Mocked                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------- |
| The Talos program and every rescue guard: caps, cooldown, staleness, pause, keeper  | The price: `MockPrice` instead of Pyth      |
| The fixed recipient and the on-chain HyperCore hook                                 | The trigger: a button, not a market move    |
| Circle's CCTP V2 devnet programs, devnet USDC and Circle's attestation (fast)       | The money: faucet devnet USDC, not real USD |
| The CctpForwarder on HyperEVM testnet crediting the owner's HyperCore testnet perps |                                             |

So a stale mock price (older than `max_price_age_secs`) fails `StalePrice`, a second rescue inside the cooldown
fails `Cooldown`, and the burn goes to the forwarder with the owner's address in the hook, exactly as on mainnet.
`tests/program/sandbox.test.ts` runs all of this against Circle's devnet CCTP programs and state in LiteSVM.

## Why it can't exist on mainnet

- `sandbox` implies `devnet` (`programs/talos/Cargo.toml`), so a sandbox build is compiled against the devnet USDC
  mint and the HyperEVM testnet forwarder. It can't hold or move mainnet USDC.
- The mainnet build compiles `sandbox_set_price`, so both builds have the same IDL and discriminators. But its
  handler always fails with `SandboxOnly` (6020), or an earlier account check fails first, so the transaction
  reverts and no `MockPrice` can ever persist.
- The mainnet build has no `MockPrice` branch: the price must be owned by the Pyth receiver, so a program-owned
  account fails with `InvalidPriceAccount`. `tests/program/sandbox-off.test.ts` checks both against `talos.so`.

## Build

```bash
npm run build:sandbox
```

This builds with `--features sandbox`, copies the result to `target/deploy/talos_sandbox.so`, then rebuilds the
mainnet `talos.so` last so that a normal deploy or test never picks up the sandbox binary. The two sandbox suites
check which build they loaded. Deploying the sandbox to devnet needs devnet SOL and faucet USDC and is not done here (B-15).
