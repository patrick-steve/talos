# Talos

**Never miss a right trade.**

Talos keeps a perps trader's backup USDC in their own Solana vault and sends it into their Hyperliquid margin in the
seconds before a crash reaches the liquidation line. A Solana program decides when the money moves and where it goes;
a keeper only presses the button.

| Live now                    | Link                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site                        | https://run-talos.vercel.app                                                                                                                      |
| Try it, no wallet needed    | https://run-talos.vercel.app/sandbox                                                                                                              |
| Protect your own position   | https://run-talos.vercel.app/app                                                                                                                  |
| Trader dashboard            | https://run-talos.vercel.app/dashboard                                                                                                            |
| Would Talos have saved you? | https://run-talos.vercel.app/check.html (paste any Hyperliquid address)                                                                           |
| Program (Solana devnet)     | [`G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY`](https://explorer.solana.com/address/G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY?cluster=devnet) |
| Keeper (running 24/7)       | https://52-175-126-142.sslip.io/api/health                                                                                                        |

**Tracks:** Best App Overall, Best DeFi, Best Agentic.

---

## Judge it in 60 seconds

1. Open **[/sandbox](https://run-talos.vercel.app/sandbox)**. A SOL long, its live price, the alarm line, the
   liquidation line and the backup the program holds.
2. Press **Crash the price**.
3. Watch the rescue as it happens: the keeper sees the alarm, the Solana program checks the price and caps, the USDC
   burns through Circle's CCTP V2 and heads for the trader's Hyperliquid margin. A stopwatch times each step.
4. Click the Solana link. It's a real devnet `rescue` transaction through Circle's real CCTP V2 programs, with every
   guard enforced on-chain.

The full product with your own wallets takes about 5 minutes:
[/app](https://run-talos.vercel.app/app) → connect a Solana wallet → connect the EVM wallet you trade with on
Hyperliquid testnet → pick a position → sign once → watch it on [/dashboard](https://run-talos.vercel.app/dashboard).

---

## The problem: right about the trade, liquidated anyway

On **Oct 10, 2025**, crypto had the largest liquidation day in its history: more than $19B of leveraged positions
were wiped out in hours. Many of those traders were right about the direction: the price came back within a day, but
their positions were already gone.

That's not a one-day event. It's how small perps traders lose money every week:

- **About 20,000 traders** reached Hyperliquid through one Solana wallet (Phantom) in two weeks.
- In a random sample of 300 of them, **46% were liquidated at least once** in 14 days.
- The median liquidated position was **about $500**, at around **20x** leverage.
- In a replay of **477 real Hyperliquid liquidations**, a backup worth 2x the position's margin would have kept
  **76–95% of them alive** for the next 24 hours. About half would have survived with a backup of just 1x.
- **98% of those liquidations gave at least a minute of warning.** The money to save them existed. It was in the
  wrong place.

Traders don't park extra margin on the exchange "just in case". It ties up money, it sits exposed to the exchange all
the time, and it's committed before you know you need it. So they run lean, and a 30-second wick takes them out.

Hyperliquid can only protect a position with money already on Hyperliquid. Its portfolio margin starts at $10,000 of
account value, twenty times the median liquidated position. Nobody covers the small trader whose backup is sitting in
a Solana wallet.

## The solution: backup that waits on Solana and arrives in seconds

**Connect → protect → watch.** Two signatures to start, none while protected.

1. **Connect your Solana wallet** (Phantom, Backpack, Solflare...).
2. **Connect your Hyperliquid account.** One signature approves the Talos agent: it can add margin and trim the
   position. It can never withdraw. It expires, and you can revoke it any time.
3. **Pick a position and set a backup.** Talos reads your open positions from Hyperliquid and suggests an alarm. You
   sign one Solana transaction that creates your reserve and deposits the backup.
4. **Done.** Your dashboard shows each protected position: distance to liquidation, the backup and its limits, keeper
   status, and a live rescue log with an explorer link at every step. Withdraw and Pause always work.

**When the crash comes:**

```
03:12:04  SOL $165.18 · alarm crossed
03:12:05  Backup sent from Solana          ↗ explorer
03:12:13  50 USDC landed in your margin    ↗ Hyperliquid
03:12:14  Liquidation price $160.40 → $151.10
```

> "Talos saved your SOL long. 49.6 USDC added, liquidation moved to $151.10."

**If the crash keeps going** and the backup runs out, an opt-in fallback trims the position 25% at a time instead of
letting it be liquidated. You keep a smaller trade, not a zero. In a replay of the real Oct 10 crash at 20x, parking 3x
margin on the exchange still lost 28% of positions. Talos's crash-proof setting (trim 25% and add 1x margin) lost none,
with less capital.

**When you close the trade,** one signature brings what's left back to Solana.

### How a rescue works

```
 Trader's Solana wallet ──deposit USDC──▶ Talos reserve (PDA per owner + Hyperliquid address + market)
                                                │
 Keeper watches every second ──▶ rescue():  fresh Pyth price past the owner's alarm?  within caps?  cooldown over?
                                                │  CCTP V2 depositForBurnWithHook (fast), hook built on-chain
                                                ▼
                                    Circle forwarder ──▶ the owner's own Hyperliquid perps balance
                                                │
 Keeper's agent key (can trade, can't withdraw) ──▶ add isolated margin, or trim 25% (opt-in)
                                                │
 Position closed ──▶ trader signs one Hyperliquid action ──▶ USDC back on Solana
```

The keeper decides _when_ to ask. The program decides _whether_ it happens and _where_ the money goes.

---

## Why Solana

> Your backup stays in your Solana vault under rules only the program can enforce, and goes to the exchange only in the
> seconds it's needed.

1. **The backup stays off the exchange until it's needed.** Margin parked on an exchange is exposed to that exchange
   around the clock and committed to the trade before you know you'll need it. With Talos, only the amount needed
   goes, and only when it's needed.
2. **A program enforces the rules, not Talos.** The destination is fixed at setup. The program verifies a fresh Pyth
   price on-chain, enforces caps and cooldown, and the owner can always withdraw. "Trust our server" becomes "read the
   program".
3. **Fast and cheap enough for a crash.** Solana confirms in about 400 ms for a fraction of a cent. Our keeper goes from
   alarm to a confirmed Solana rescue in **about 1.1 s** on devnet. Circle's CCTP V2 fast transfer carries it the rest
   of the way: a real mainnet transfer we built landed in a Hyperliquid perps balance **8.5 s** after the Solana block.
4. **The traders' money is already there.** 20,000 traders reached Hyperliquid through one Solana wallet in two weeks.
   They hold USDC on Solana. Talos makes that USDC useful for the trades they already make.
5. **Solana becomes the collateral hub for perps.** Today a trader pre-funds margin separately on every venue. With
   Talos their stablecoins live in one place, a vault on Solana, and go out to whichever venue needs them: Hyperliquid
   today, Solana's own perps venues next, any venue Circle's CCTP reaches after that. When a trade closes, the money
   comes home to Solana.

**Solana depth in this build:** an Anchor program with on-chain Pyth price verification, CPI into Circle's CCTP V2
`depositForBurnWithHook` with the Hyperliquid hook built on-chain, PDA vaults per owner and market, wallet-adapter
onboarding, a TypeScript SDK, and a Jupiter Perps CPI proof that a program PDA can open a position request.

---

## Why you can trust it

**The keeper can push the button. It can't take the car.**

| The keeper can                                            | The keeper can't                                         | The owner can, always            |
| --------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| send the backup when a fresh Pyth price is past the alarm | send it anywhere but the owner's own Hyperliquid address | withdraw, even while paused      |
| nudge the alarm within a limited band per hour            | go over the per-rescue or hourly caps                    | pause                            |
| add margin or trim on Hyperliquid                         | withdraw from Hyperliquid                                | change the alarm, caps or keeper |

Enforced by the program, each with a failing test:

- The principal only goes to the Hyperliquid address fixed at setup. The program builds the CCTP hook and both
  recipients itself; the keeper never names a destination.
- Only the stored keeper can call `rescue`, and only with a fully verified Pyth price for the right feed, fresh within
  the owner's limit, past the owner's alarm.
- Per-rescue cap, rolling hourly cap (amount plus fee), cooldown between rescues, and a ceiling on Circle's fee.
- The keeper may move the alarm at most every 30 s and only within a band around its anchor per hour; an owner alarm
  change re-anchors it.
- Circle's two program IDs are pinned.
- No admin key in the logic. The owner can withdraw at any time.
- The devnet sandbox build can't touch mainnet USDC, and the mainnet build refuses mock prices.

---

## Proof

| Claim                                                                       | How to check                                                    | Result                                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A Solana → Hyperliquid CCTP V2 fast transfer lands in the perps balance     | `npm run test-transfer -- --send`, `npm run watch-credit`       | Real mainnet transfer: credited **8.5 s** after the Solana block                    |
| The keeper rescues live on devnet                                           | `/sandbox` → Crash                                              | Alarm to confirmed Solana rescue in **about 1.1 s**                                 |
| Our CCTP burn is byte-for-byte what real Solana → Hyperliquid transfers use | `npm run verify:cctp`                                           | **6/6** recent mainnet transfers match                                              |
| Our sweep matches real Hyperliquid → Solana receives                        | `npm run verify:receive`                                        | **5/5** recent mainnet receives match                                               |
| Every guard holds, and a rescue runs through Circle's real CCTP V2 programs | `npm run build:sandbox && npm run test:program`                 | **46/46** LiteSVM tests on a snapshot of mainnet state                              |
| Keeper, alarm, encoding, sweep, app and CLI logic                           | `npm run test:unit`                                             | **397** unit tests pass                                                             |
| The alarm fires early enough in the Oct 10, 2025 crash                      | `npx tsx sim/oct10-alarm.ts SOLUSDT` (and `BTCUSDT`, `ETHUSDT`) | **375/375** liquidations warned at least 17 s ahead; a rescue needs about 10 s      |
| The rescue saves what parking margin saves, with the money off the exchange | `npx tsx sim/oct10-lanes.ts`                                    | Of 864 positions: no backup 375 liquidated, parked 84, Talos 84, Talos + trim **0** |
| A program can act on Solana perps venues                                    | `npm run cpi-proof`                                             | A program PDA opens a Jupiter Perps position request, 3/3                           |

Transfer speed across 110 real CCTP V2 fast transfers to Hyperliquid: **median 7.4 s, 90% within 8.4 s**. Circle's
forwarder credited the right address in **127 of 127** transfers we checked. A fresh Pyth price tracks Hyperliquid's
mark within **about 0.1%**.

---

## Questions judges ask

**Can the keeper steal my money?**
No. The keeper never names a destination. The program writes your own Hyperliquid address, fixed at setup, into every
transfer, and caps each rescue and each hour. A stolen keeper key can at most send your own money, in capped amounts,
to your own account. You pause or replace the keeper, then withdraw.

**Who holds the money? Is this custodial?**
A program vault holds it, not Talos. You can withdraw any time, even while paused. There's no admin key in the logic.

**Why not just add more margin?**
To match a 2x backup you'd park 3x your margin on the exchange around the clock: exposed to the exchange and committed
to that one trade. Talos keeps it in your Solana vault and commits it only when the position is in danger. The data
says traders don't park the extra: the median liquidated trader was at 20x.

**Why not a stop-loss?**
A stop-loss closes you on the wick. Talos keeps you in the trade.

**Isn't this a Hyperliquid feature?**
Hyperliquid can only protect you with money already on Hyperliquid. Talos uses money that's still on Solana. Hyperliquid's
portfolio margin starts at $10,000 of account value; the median liquidated position we sampled was about $500.

**Why not hold the backup on HyperEVM?**
Then the money is already on the exchange, which is exactly what Talos avoids.

**Is a few seconds fast enough?**
On Oct 10, 2025, our alarm fired before all 375 would-be liquidations, at least 17 s early. A rescue needs about 10 s.
Across 477 real liquidations, 98% gave at least a minute of warning, with a median of almost 6 hours.

**What about a real crash, not a wick?**
Topping up alone can't save 20x in an Oct 10-type crash, so the fallback trims the position instead. In the Oct 10
replay, the crash-proof setting lost 0% of positions where 3x parked margin lost 28%. The default (top up first, trim
only if the backup runs out) lost under 0.5%.

**What does a rescue cost?**
About $0.25 plus 0.01% in Circle fees, capped by the owner. Solana's own fee is a fraction of a cent.

**What if Circle downgrades the fast transfer?**
That happens when the fee offered is too low, so the keeper re-quotes Circle's fee on every rescue, inside the owner's
cap. Worst case it becomes a standard transfer at about 28 s.

**What if the keeper is down?**
Nothing fires, and you're exactly where you'd be without Talos: your money stays withdrawable in the vault. Because the
program checks the price and fixes the destination itself, opening rescues to many keepers is a direct next step.

**What if Pyth and Hyperliquid disagree on the price?**
We measured a fresh Pyth price within about 0.1% of Hyperliquid's mark. The program allows a tolerance of at most 2%.

**Is this insurance?**
No pool, no premium, no underwriter. It moves your own money between your own accounts by rules you set.

**Doesn't this just help people over-leverage?**
It turns "liquidated by noise" into "survived noise". If you're wrong in a trend you still lose, in a controlled way.

**Why wouldn't a wallet just build this?**
They could, and we'd like them to. The program and SDK are open source; any Solana wallet can add a "Protect this
position" toggle with one call.

---

## Path to mainnet

The program is deployed on Solana devnet and the keeper runs live against it. The route itself is proven on mainnet:
our transfer landed in a Hyperliquid perps balance in 8.5 s, and our instruction builder matches real mainnet transfers
byte for byte. Going live is a deploy, not a rewrite:

1. Deploy the mainnet build (already built and tested: it pins Circle's mainnet programs and refuses mock prices).
2. Move the upgrade authority to a multisig, then freeze it.
3. Point the keeper at mainnet RPC and Hyperliquid mainnet. Same code, one config.
4. Security review, then open with small caps per reserve.

## Roadmap

1. **One vault, every venue.** The same reserve protects positions on Solana perps venues (the Jupiter Perps CPI proof
   already runs) and any venue Circle's CCTP reaches. Solana becomes where perps collateral lives.
2. **The parked backup earns while it waits.** Most of the reserve lent on Solana (Kamino, Jupiter Lend), with an
   instant slice in plain USDC for the first rescue. The keeper pulls the rest back as the position nears its line.
   Margin parked on an exchange can't do this.
3. **The Talos AI advisor (Agentic).** An agent reads your Hyperliquid account, finds the trades a crash could kill,
   sizes the backup from the replay data, and drafts the protection for you to sign. It never signs and never touches
   the rescue path. Exposed as an MCP server so any trading agent can protect the positions it opens: _"Trading agents
   open positions. Talos is how they keep them alive."_
4. **A Talos wallet, non-custodial.** Sign in with a passkey and get a Solana wallet and a Hyperliquid key in one place.
   One setup step instead of two wallets.
5. **"Protect this position" as a Solana Action / Blink**, so any Actions-capable wallet or X post shows the toggle
   with zero integration code.
6. **Permissionless keepers.** The program already checks the price and fixes the destination, so anyone can be allowed
   to trigger a rescue.
7. **Business model:** a small fee taken only when a rescue succeeds.

---

## SDK: protect a position in one call

`protect` builds the instructions that create the trader's reserve (caps, alarm, keeper) and deposit the backup USDC;
the wallet signs them. `onRescue` reports each rescue. This exact block runs in `tests/program/sdk.test.ts`.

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

## Repo layout

| Folder            | What lives there                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `programs/talos/` | Anchor program: `init_reserve`, `deposit`, `withdraw`, `update_params`, `set_paused`, `update_alarm`, `rescue`, `sandbox_set_price` (sandbox build only) |
| `keeper/src/`     | The keeper: watcher, rescue executor, Hyperliquid top-up and trim, sign-up, event stream, sandbox endpoints                                              |
| `sdk/src/`        | TypeScript SDK (`@talos/sdk`): CCTP encoding, program client, alarm math, sweep                                                                          |
| `app/`            | The web app: landing, `/sandbox`, `/app` onboarding, `/dashboard`, `/check.html`                                                                         |
| `scripts/src/`    | Owner CLI (`npm run reserve`), sweep, mainnet transfer, credit watch, chain verifiers                                                                    |
| `sim/`            | Oct 10, 2025 replays and the Jupiter Perps CPI proof                                                                                                     |
| `tests/`          | `tests/unit/` (any OS), `tests/program/` (LiteSVM against Circle's real CCTP programs), `tests/helpers/`, `tests/fixtures/`                              |
| `deploy/`         | Keeper service and reverse-proxy config                                                                                                                  |

## Build and test

Node 24, Rust, the Solana CLI and Anchor 1.x. On Windows, run inside WSL (LiteSVM has no Windows build).

```bash
npm install
npm run build:sandbox         # build the sandbox and mainnet programs
npm run fetch:fixtures        # Circle's CCTP programs and mainnet state for the LiteSVM tests
npm run check                 # lint, typecheck, unit tests, cargo fmt + clippy, LiteSVM program tests
npm run verify:cctp           # read-only mainnet: rebuild recent real Solana → Hyperliquid transfers
npm run verify:receive        # read-only mainnet: rebuild recent real Hyperliquid → Solana receives
npm run cpi-proof             # Jupiter Perps CPI proof in LiteSVM
npx tsx sim/oct10-alarm.ts SOLUSDT && npx tsx sim/oct10-lanes.ts   # Oct 10 replays
```

CI runs lint, typecheck, unit tests, the web app build and the Rust checks on every PR.

## Built before vs during the hackathon

- **Before:** research only. Transfer-latency measurements across 110 real CCTP transfers, the 477-liquidation replay,
  the Oct 10 crash simulations, the Phantom trader sample, the Pyth-vs-Hyperliquid price study, and a first Jupiter
  Perps CPI test (Nov 25, 2026).
- **During:** everything in this repo. A working prototype was written on Nov 26, 2026 in a separate local repo; this
  repo re-implements it feature by feature through 50+ reviewed pull requests: the program, keeper, SDK, web app, onboarding, dashboard, sandbox and deploy. The git history
  has every step.

## License

Apache-2.0 ([LICENSE](LICENSE)). Circle's CCTP layouts are from
[circlefin/solana-cctp-contracts](https://github.com/circlefin/solana-cctp-contracts) (Apache-2.0).
