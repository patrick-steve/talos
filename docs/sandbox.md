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
`InvalidPriceAccount`. The keeper side (below) serves the crash button.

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

## Keeper side

A position in the keeper config with a `sandbox` block is simulated: the keeper does not read the venue, it watches a
cross position at `liqPx` whose mark is a price it sets (`keeper/src/sandbox.ts`). See
`keeper/config.sandbox.example.json`:

```json
{
  "cluster": "devnet",
  "testnetHl": true,
  "rpc": "https://api.devnet.solana.com",
  "positions": [
    {
      "owner": "<owner>",
      "hlUser": "0x<testnet address>",
      "coin": "SOL",
      "sandbox": { "side": "long", "liqPx": 60, "startPrice": 75 }
    }
  ]
}
```

`side` is `long` or `short`, `liqPx` and `startPrice` are > 0 with `startPrice` on the safe side, `size` (default 1)
is optional. Two guards keep it off mainnet:

- **Config gate:** `loadConfig` refuses any sandbox position unless `cluster` is `"devnet"` (the default is
  `"mainnet"`) and `testnetHl` is `true`.
- **Genesis check:** at start the keeper reads the RPC's genesis hash (one read-only call) and exits unless it is
  devnet's, `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. That catches a devnet config pointed at a mainnet RPC.

The buttons are POST routes on the events server (loopback only, JSON body, CORS for any origin). An optional
`reserve` (base58) in the body picks the position; without one the first sandbox position is used. Each sends
`sandbox_set_price` (skipped in `DRY_RUN`), moves the simulated mark, emits `sandbox_price` and returns
`{ reserve, price }`. A bad body returns 400 with `{ error }`.

```bash
curl -X POST localhost:8787/crash -H 'content-type: application/json' -d '{}'
curl -X POST localhost:8787/price -H 'content-type: application/json' -d '{"price":70}'
curl -X POST localhost:8787/reset -H 'content-type: application/json' -d '{}'
```

- `/crash` sets `liqPx * (1 + floor/2)` for a long, `liqPx * (1 - floor/2)` for a short, rounded to 4 decimals, with
  `floor` the coin's alarm floor (1.4% for SOL: liq 60 crashes to 60.42). That is inside the alarm, short of
  liquidation.
- `/reset` sets `startPrice` back.
- `/price` takes a JSON number > 0; a string, zero, negative or missing price is a 400.

In sandbox mode the alarm uses sigma 0 (the floor alone) and skips the 60-tick warm-up, so the tick after a crash
alarms. The rescue reads the reserve's `MockPrice` instead of Hermes and passes it to `rescue` with no Pyth post. The
owner's on-chain `alarmPriceE8` must sit on the safe side of the crash price (for the long above, say 61 for
`liqPx` 60), or the rescue is skipped as not crossed. After the CCTP credit the keeper emits `margin_added` with
`sandbox: true` and `note: "simulated position; the credit is real on Hyperliquid testnet"`; `rescue_sent` and the
rescue-log line also carry `sandbox: true`. The executor never shrinks a sandbox position and `main.ts` gives it no
agent, so there is no top-up and no shrink. A `MockPrice` older than the reserve's `maxPriceAgeSecs` (60 s by default)
is skipped (`rescue_skipped` with `stale: true`) instead of sent, since the program would reject it: press crash again.
Presses run one at a time, so the simulated mark always matches the `MockPrice` that landed last.

Real: the devnet `rescue`, the CCTP V2 burn and attestation, and the credit to the testnet perps balance (that last step
has not been seen live yet: see [rescue-log.md](rescue-log.md#live-runs)). Simulated: the position and its liquidation
price.

The sandbox program runs on devnet at `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`, with a funded reserve and the
keeper on a server; its first runs are in [rescue-log.md](rescue-log.md#live-runs). A judge:

1. Open the app's sandbox view; it streams `/events`.
2. Press crash (or `curl /crash`). Watch `sandbox_price`, `alarm`, `rescue_sent`, `solana_confirmed`, `hl_credited` and
   `margin_added` arrive with their `secondsSinceAlarm`.
3. Check the devnet transaction and the testnet perps balance. Press reset; the cooldown applies to the next crash.

## Recipient must exist on Hyperliquid mainnet

Circle's [CCTP on HyperCore](https://developers.circle.com/cctp/concepts/cctp-on-hypercore) page, "Testnet recipient
address limitations":

> The recipient address must already exist on HyperCore mainnet.
>
> Addresses that already exist on mainnet can only receive up to $1000 testnet USDC.
>
> Transfers to addresses without mainnet state fail silently.

We hit this on the first live sandbox rescue (Nov 27): Solana devnet tx
`WmZbHAQhojSbyU3ueE1qfvkx6teSvujqHoU4Kc1dPEiYjV3CNBk8xkMMK2wDEkZWB9FN3taUQnKFZCDja73k9qm` burned 10 devnet USDC, and
Iris reported the message complete with forward tx
`0x65b9002f533b45140a48459e6760753c58a64486bc5700b6b5b5a28fd10715a0`, but nothing was credited on testnet. The
recipient's `userRole` was `missing` on mainnet. So the sandbox recipient must be an address with mainnet history,
and it receives at most $1000 of testnet USDC.

`checkRecipient` in the SDK asks the mainnet info endpoint for `userRole`. `reserve init` with a non-mainnet mint
refuses a `missing` address, or one whose check fails, unless `--force-recipient` is given. A keeper with
`testnetHl` drops such a position, or one whose check fails, at startup with an `error` event, and a testnet credit
timeout names this as the likely cause. On mainnet a new account is fine: Circle credits it in full and charges a
1 USDC activation fee on its first outbound action.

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
check which build they loaded. The sandbox build is deployed on devnet (program id above); deploying it needs devnet SOL
and faucet USDC.
