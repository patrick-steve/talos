# Talos

**Never miss a right trade.** In a fast crash like Oct 10, 2025, traders who were right about the direction got
liquidated in minutes, then watched the price come back. Talos is for Hyperliquid perps traders who hold through
volatility: backup USDC waits in your own Solana wallet, and when a position nears liquidation, Talos sends it straight
into your Hyperliquid perps balance over Circle's CCTP V2 fast transfer. When you close, you sweep what is left back
to Solana.

**Live now (Solana devnet):** the site at https://run-talos.vercel.app, a judge sandbox at
[/sandbox](https://run-talos.vercel.app/sandbox), onboarding at [/app](https://run-talos.vercel.app/app), a trader
dashboard at [/dashboard](https://run-talos.vercel.app/dashboard), the program
[`G1mvfq7…1JPY`](https://explorer.solana.com/address/G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY?cluster=devnet) and the
keeper on a server ([health](https://52-175-126-142.sslip.io/api/health)).

## Try it in 60 seconds (no wallet needed)

1. Open **[run-talos.vercel.app/sandbox](https://run-talos.vercel.app/sandbox)**. You see a test SOL long, its live
   price, the alarm and liquidation lines, and the backup the program holds.
2. Press **Crash the price**. The test price drops just inside the alarm.
3. Watch the rescue arrive as three stops with a stopwatch: **Solana** (a real devnet `rescue` transaction),
   **Circle** (the real CCTP V2 burn, attestation and forward to Hyperliquid testnet), **Hyperliquid** (the credit).
4. Click the Solana link: the transaction is on the devnet explorer, through Circle's real programs and every guard
   (caps, cooldown, fresh price, fixed destination).

What's simulated: the position, the price trigger and the last credit. Hyperliquid testnet currently drops CCTP
deposits ([hyperliquid-dex/node#177](https://github.com/hyperliquid-dex/node/issues/177)), so once Circle's forward
completes the keeper credits the simulated position, and the terminal links Circle's forward instead of Hyperliquid;
on mainnet the same transfer was credited in 8.5 s. The reserve is shared: each crash is a real rescue while the hour's
caps allow, and once they are spent the next crash trims the test position 25% instead of sending. Details:
[docs/sandbox.md](docs/sandbox.md).

**The full flow with your own wallet (about 5 minutes):** [/app](https://run-talos.vercel.app/app) → connect Phantom
on devnet and an EVM wallet on Hyperliquid testnet → pick an open position → sign once on Solana → it opens
[/dashboard](https://run-talos.vercel.app/dashboard), live. This needs devnet USDC, an open Hyperliquid testnet position
(min order $10), and an address with Hyperliquid mainnet history (Circle's testnet rule). Crash only drives the sandbox
position, so a real reserve waits for a real market move.

> **Unaudited, experimental hackathon code.** Don't deposit more than you can lose. During the hackathon the deployer
> holds the program's upgrade authority. See the [limits](docs/security-model.md#limits-said-plainly).

## How it works

```
 wallet ──deposit USDC──▶ Talos reserve (Solana program, one PDA per owner + HyperCore address + market)
                                │
 keeper sees danger ──▶ rescue(): fresh Pyth price crossed the owner's alarm? caps OK?
                                │  CCTP V2 depositForBurnWithHook (fast), hook built on-chain
                                ▼
                   Circle forwarder ──▶ the owner's own HyperCore perps balance
                                │
 keeper (trader's agent key: can trade, can't withdraw) ──▶ add isolated margin, or shrink 25% (opt-in)
                                │
 position closed ──▶ trader signs sendToEvmWithData ──▶ USDC back in the Solana wallet (or the reserve)
```

The keeper can push the button but can't take the car: the destination is fixed when the reserve is created, and
every rescue needs a fresh, fully verified Pyth price past the owner's alarm. The keeper can move that alarm within
an hourly band, though, so the hard limits are the fixed destination and the caps; a stolen keeper key can still lose
up to 5% of each rescue to Circle fees, inside the hourly cap, until the owner pauses ([security model](docs/security-model.md#if-the-keepers-key-is-stolen)).

## What's verified

Every result below is from a run on 2026-11-26. The two live rows are real transactions (one mainnet run, two devnet
runs; [rescue-log.md](docs/rescue-log.md#live-runs)); every other mainnet call is read-only, and the verifiers scan
recent transfers, so their sample changes between runs. LiteSVM runs Circle's real CCTP V2 programs on a snapshot of
mainnet (and devnet) state; it is a local simulation, not a live transfer.

| Claim                                                                            | Command                                                                               | Result                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Our CCTP burn is byte-for-byte what real Solana to HyperCore transfers use       | `npm run verify:cctp`                                                                 | 6/6 recent mainnet transfers MATCH                                                         |
| Our sweep relay matches real HyperCore to Solana receives                        | `npm run verify:receive`                                                              | 5/5 recent mainnet receives MATCH                                                          |
| The guards hold, and a rescue runs through Circle's real CCTP V2 programs        | `anchor build --arch v0 && npm run build:sandbox && npm run test:program`             | 46/46 LiteSVM tests pass                                                                   |
| The keeper, alarm, encoding, sweep and CLI logic                                 | `npm run test:unit`                                                                   | 144/144 pass                                                                               |
| The "For wallets" snippet below runs verbatim; the sandbox exists only on devnet | `tests/program/sdk.test.ts`, `tests/program/sandbox*.test.ts` (inside `test:program`) | pass (drift test included)                                                                 |
| The alarm fires early enough in the Oct 10, 2025 crash                           | `npx tsx sim/oct10-alarm.ts SOLUSDT` (and `BTCUSDT`, `ETHUSDT`)                       | 375/375 liquidations warned at least 17 s ahead (a rescue needs 10.4 s)                    |
| The rescue protects as well as parking the same money on the venue               | `npx tsx sim/oct10-lanes.ts`                                                          | liquidated of 864: no backup 375, parked 84, rescue 84, rescue + shrink 0                  |
| A program PDA can open a Jupiter Perps position request (roadmap)                | `npm run cpi-proof`                                                                   | 3/3 OK, no `CPINotAllowed`                                                                 |
| Live on mainnet: a Solana to HyperCore fast transfer is credited                 | `npm run test-transfer -- --send`, `npm run watch-credit`                             | n = 1, hand-built (not a keeper rescue): 9.701477 of 10 USDC credited 8.5 s after the burn |
| Live on devnet: the keeper's sandbox rescue, alarm to Solana confirm             | `curl -X POST <keeper>/api/crash` ([sandbox.md](docs/sandbox.md))                     | 2 runs: 3.601 s, 1.076 s; testnet credit not seen (open)                                   |

The replays are simulations: in-sample (the alarm floors were tuned on this day), Binance spot 1 s klines as a stand-in
for the mark price, no funding, fast-allowance limits or keeper downtime ([alarm.md](docs/alarm.md),
[oct10-replay.md](docs/oct10-replay.md)).

## Guards

The full list, each with its test, is in [docs/security-model.md](docs/security-model.md).

- The principal only goes to the HyperCore address fixed at setup (Circle keeps the fee); the program builds the hook
  and both CCTP recipients.
- Only the stored keeper can call `rescue`, and only with a fully verified Pyth price for the right feed, at most
  `max_price_age_secs` old, past the owner's alarm.
- Per-rescue cap, hourly cap (amount plus fee), cooldown between rescues, and a `maxFee` ceiling (at most 2 USDC and
  5% of the amount).
- The keeper may move the alarm at most every 30 s and only within a band around its anchor (at most 20%, default
  10%) per hour; an owner alarm change re-anchors it.
- Circle's two program ids are pinned.
- The owner can withdraw at any time, even while paused. There is no admin key.
- The agent key can trade and add margin but can't withdraw; the sweep back is signed by the trader.
- The devnet sandbox build can't target mainnet USDC, and the mainnet build refuses mock prices.

## Program

Program ID: `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`. **Not deployed on mainnet yet**; the sandbox build runs on
devnet at this id ([rescue-log.md](docs/rescue-log.md#live-runs)). Accounts and instructions:
[docs/program.md](docs/program.md).

## For wallets

A "Protect this position" toggle is one call and one signature. `protect` builds the instructions that create the
trader's reserve (caps, alarm, keeper) and deposit the backup USDC; the wallet signs them. `onRescue` reports each
rescue. You supply `connection`, `wallet`, the trader's HyperCore address `hlUser`, the `keeper` public key and
`notify`. The same block runs in `tests/program/sdk.test.ts`. The full API is in [docs/sdk.md](docs/sdk.md).

```ts
import { Transaction } from "@solana/web3.js";
import { onRescue, protect } from "@talos/sdk";

const { instructions, reserve, alarmPrice, created } = await protect(connection, {
  owner: wallet.publicKey,
  hlUser, // rescues can only ever go to this address
  coin: "SOL",
  side: "long",
  liqPx: 60.8,
  keeper,
  depositUsdc: 50,
});
await wallet.sendTransaction(new Transaction().add(...instructions), connection);
const stop = onRescue(connection, notify, { hlUser }); // stop() unsubscribes
```

## Layout

| Folder            | What lives there                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `programs/talos/` | Anchor program: `init_reserve`, `deposit`, `withdraw`, `update_params`, `set_paused`, `update_alarm`, `rescue`, `sandbox_set_price` (sandbox build only) |
| `sdk/src/`        | TypeScript SDK (`@talos/sdk`): CCTP encoding, program client, alarm math, sweep                                                                          |
| `keeper/src/`     | The keeper: watcher, rescue executor, agent top-up and shrink, event stream, sandbox endpoints, `agent-check`                                            |
| `scripts/src/`    | Owner CLI (`npm run reserve`), sweep, first test transfer, credit watch, chain verifiers                                                                 |
| `sim/`            | Oct 10, 2025 replays and the Jupiter Perps CPI proof (data downloads are not committed)                                                                  |
| `tests/`          | All tests: `tests/unit/` (any OS), `tests/program/` (LiteSVM, Linux/WSL), `tests/helpers/`, `tests/fixtures/`                                            |
| `docs/`           | All docs, indexed in [docs/README.md](docs/README.md); one PRD per feature in [docs/prd/](docs/prd/)                                                     |

## Build and test

Node 24, Rust, the Solana CLI and Anchor 1.x. On Windows, run everything inside WSL (LiteSVM has no Windows build):

```bash
wsl -e bash -lc 'source ~/.cargo/env; export PATH=$HOME/node24/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH; cd /mnt/c/Users/patri/Documents/dev3pack/talos && bash'
```

```bash
npm install
npm run build:sandbox         # target/deploy/talos_sandbox.so, then talos.so (anchor build --arch v0: LiteSVM 0.8 can't load SBPF v3)
npm run fetch:fixtures        # Circle's .so files into tests/fixtures/mainnet/, and refreshes the committed JSON state
npm run fetch:fixtures:devnet # same for tests/fixtures/devnet/ (git checkout tests/fixtures keeps the pinned state)
npm run check                 # lint, typecheck, unit tests, cargo fmt + clippy, LiteSVM program tests
npm run verify:cctp           # read-only mainnet: rebuild recent real Solana to HyperCore transfers
npm run verify:receive        # read-only mainnet: rebuild recent real HyperCore to Solana receives
npm run cpi-proof             # Jupiter Perps CPI proof in LiteSVM
npx tsx sim/oct10-alarm.ts SOLUSDT && npx tsx sim/oct10-lanes.ts   # Oct 10 replays (download Binance klines once)
```

CI runs lint, typecheck, unit tests and the Rust checks. It skips `test:program`, which needs the Solana toolchain and
`npm run build:sandbox` (rerun it after every program change); run it locally before opening a PR. How to contribute:
[CONTRIBUTING.md](CONTRIBUTING.md).

## Not yet verified live

- A mainnet keeper rescue end to end (only a hand-built transfer has run on mainnet; see
  [docs/rescue-log.md](docs/rescue-log.md#live-runs)).
- A sandbox rescue credited on the Hyperliquid testnet (the devnet side runs; the last credit is open).
- The agent key on the Hyperliquid testnet (`npm run agent-check`: trade and add margin allowed, withdraw refused).
- A live sweep from HyperCore back to Solana (`npm run sweep -- --send`).

## Prior work

- **Research (before the build):** transfer-latency measurements, a 477-liquidation replay, crash simulations and
  protocol checks. These live outside this repo, in the team's research notes.
- **Jupiter Perps CPI test:** first run on Nov 25, 2026; `sim/jupiter-cpi/` carries it into this repo
  ([docs/jupiter-cpi-proof.md](docs/jupiter-cpi-proof.md)).
- **Prototype:** a working prototype was written on Nov 26, 2026 in a separate local repo. This repo re-implements it
  feature by feature through reviewed PRs (#1 to #14, then the one adding this README), starting Nov 26, 2026. Each
  PRD in [docs/prd/](docs/prd/) says what was ported and what changed; the git history has every step.

## License

Apache-2.0 ([LICENSE](LICENSE)). Circle's CCTP layouts are from
[circlefin/solana-cctp-contracts](https://github.com/circlefin/solana-cctp-contracts) (Apache-2.0).
