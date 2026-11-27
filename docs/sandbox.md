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
is optional. A sandbox config holds that one position only (the /sandbox page shows one). Two guards keep it off
mainnet:

- **Config gate:** `loadConfig` refuses any sandbox position unless `cluster` is `"devnet"` (the default is
  `"mainnet"`) and `testnetHl` is `true`.
- **Genesis check:** at start the keeper reads the RPC's genesis hash (one read-only call) and exits unless it is
  devnet's, `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. That catches a devnet config pointed at a mainnet RPC.

The buttons are POST routes on the events server (loopback only, JSON body, CORS for any origin). An optional
`reserve` (base58) in the body picks the position; without one the first sandbox position is used. Each sends
`sandbox_set_price` (skipped in `DRY_RUN`), moves the simulated mark, emits `sandbox_price` and returns
`{ reserve, price }`. A bad body returns 400 with `{ error }`.

On the server they are public under `/api/` (`https://52-175-126-142.sslip.io/api/crash`, see
[deploy.md](deploy.md)); locally they sit at the events port:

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
rescue-log line also carry `sandbox: true`. `main.ts` gives a sandbox position no agent, so there is no real top-up
and no venue order; once the reserve is spent the opt-in shrink cuts the simulated position instead (see
[Both moves](#both-moves)). A `MockPrice` older than the reserve's `maxPriceAgeSecs` (60 s by default)
is skipped (`rescue_skipped` with `stale: true`) instead of sent, since the program would reject it: press crash again.
Presses run one at a time, so the simulated mark always matches the `MockPrice` that landed last.

Real: the devnet `rescue`, the CCTP V2 burn and attestation, and the credit to the testnet perps balance (that last step
has not been seen live yet: see [rescue-log.md](rescue-log.md#live-runs)). Simulated: the position, its liquidation
price and its cut.

The sandbox program runs on devnet at `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`, with a funded reserve and the
keeper on a server; its first runs are in [rescue-log.md](rescue-log.md#live-runs). A judge:

1. Open the app's `/sandbox` page, the Talos terminal; it streams `/api/events`. It shows the test position and its
   price with the alarm and liquidation lines, the backup and its limits (from the keeper's `backup` event), the
   rescue as three stops (Solana, Circle, Hyperliquid) with a stopwatch, and the keeper's steps as a log.
2. Press crash (or `curl -X POST <host>/api/crash`). Watch `sandbox_price`, `alarm`, `rescue_sent`, `solana_confirmed`, `hl_credited` and
   `margin_added` arrive with their `secondsSinceAlarm`.
3. Check the devnet transaction and the testnet perps balance.
4. Keep the price where it is (or press crash again) after the cooldown: with a `--shrink` reserve whose hourly cap the
   first rescue used up, `refused_cap` and `shrunk` follow (the steps are in [Both moves](#both-moves)).
5. Press reset; the cooldown applies to the next crash. Reset does not touch the program's hourly window or the
   keeper's 60 s cut gap, so Move 1 shows again only once the window expires, about an hour after the first rescue:
   a crash before then goes straight to the cut (and gives no cut within 60 s of the last one).

## Both moves

The product is money first, then size. The crash button shows both, in that order: Move 1 is a real devnet rescue,
Move 2 is the 25% cut on the simulated position once the reserve can no longer pay.

Setup: the reserve must be created with `--shrink` (`status` shows `shrink on`) and an hourly cap that one rescue uses
up, e.g. `--per-rescue 10 --per-hour 10.5 --fee-cap 0.5` (the window counts amount plus fee, and the keeper leaves room
for the largest fee). The cooldown (`--cooldown`, 30 s by default) is the program's. An existing reserve opts in
with `npm run reserve -- set-shrink on --hl 0x.. --coin SOL` ([owner-cli.md](owner-cli.md)). The deployed devnet reserve has
not been re-initialised with these caps (the CLI default hourly cap is twice the per-rescue cap), so even with the
cut on, the first crash in a window is a real rescue, a second one in the same hour is another real rescue, and only
the alarm after that gives the cut.

The judge's buttons:

1. **reset.** Price, simulated size and `liqPx` go back to the config.
2. **crash.** Move 1: `sandbox_price`, `alarm`, `rescue_sent`, `solana_confirmed`, `hl_credited`, `margin_added`.
3. **Wait out the cooldown with the price held**, or press **crash** again after it (that re-sets the `MockPrice` inside
   the alarm of the current `liqPx`). The keeper alarms on every crossed tick, so the next one gives `refused_cap` (the
   hour's cap is spent; it repeats on every tick between cuts) and then Move 2: `shrunk` with `sandbox: true`, `fraction` 0.25, `sizeBefore`, `sizeAfter`,
   the new `liqPx`, `readdedUsdc` 0 and a `note`. An empty vault gives `reserve_empty` then `shrunk` the same way.
4. **Keep holding.** At most one cut per 60 s (`SHRINK_GAP_MS`, the real path's constant), each 25% of what is left:
   size 1, 0.75, 0.5625, 0.421875 (rounded to 6 decimals). For SOL from the crash price the first two cuts stay inside the alarm and the third
   clears it (`alarm_cleared`).
5. **reset** restores price, size and `liqPx`, but not the program's hourly window or the 60 s cut gap: Move 1 can be
   shown again only after the window expires, about an hour after the first rescue. A crash before then goes straight
   to `refused_cap` and the cut, and within 60 s of the last cut gives only `refused_cap`.

The cut (`Sandbox.cut`): a reduce-only cut at mark `M` keeps the equity, and the real isolated path re-adds the freed
margin, so with `k = 1 - 0.25` a long's `liqPx` becomes `M - (M - liqPx) / k` and a short's `M + (liqPx - M) / k`: the
distance grows by 4/3. A mark at or past `liqPx` (only `POST /price` can set one) is a liquidated position, so
there is no cut. Caveat: this ignores maintenance margin and fees, so it shows the direction and size of the
move, not the venue's exact number. No cut has run live on Hyperliquid.

| Simulated                                     | Real                                                              |
| --------------------------------------------- | ----------------------------------------------------------------- |
| The position, its size, its cut and `liqPx`   | The devnet `rescue` and its caps and cooldown                     |
| The trigger (the `MockPrice` a button sets)   | The CCTP V2 burn, the attestation and the testnet perps credit    |
| No venue order: the agent key is never loaded | The `shrinkOptIn` flag the keeper reads from the on-chain reserve |

## The credit is simulated (F-29)

Hyperliquid testnet does not credit CCTP deposits right now, even to a recipient that meets Circle's documented
conditions: Iris reports the message complete and the HyperEVM forward succeeds, but HyperCore never credits it
([hyperliquid-dex/node#177](https://github.com/hyperliquid-dex/node/issues/177), open, no maintainer reply; see also
[#138](https://github.com/hyperliquid-dex/node/issues/138)). So in sandbox mode on testnet the keeper does not wait on
the Hyperliquid ledger. It polls Iris for the burn until `forwardState` is `COMPLETE` (real), then adds the amount
Circle delivered (amount less `feeExecuted`) to the simulated position's margin (`Sandbox.topUp`, which moves `liqPx`
by `usdc / coin held`) and emits `hl_credited` with `simulated: true`, `forwardTxHash` and the new `liqPx`. The
terminal says "Credited (simulated)" and links Circle's record of the forward. A `FAILED` forward, or none within
120 s, is an `error` and nothing is credited. The mainnet path is unchanged: it waits for the real ledger credit.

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
