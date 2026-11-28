<p align="center"><img src=".github/brand/banner.png" alt="Talos: trade anywhere, keep your money on Solana" width="100%"></p>

# <img src=".github/brand/logo.svg" alt="" width="36" height="36"> Talos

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

### Talos Advisor (Agentic)

In [/app](https://run-talos.vercel.app/app) and [/sandbox](https://run-talos.vercel.app/sandbox), **Ask the advisor**
starts an agent: Claude (`claude-opus-5-5`, in a Vercel function) with five read-only tools over Talos's own engine.
`get_positions` reads your open Hyperliquid positions, ranked by liquidation risk. `check_protectable` confirms the
market has a Pyth feed. `replay_oct10` replays a position through its coin's worst hour of Oct 10, 2025 on the same
lanes engine that decides real rescues, with a backup and optional trims. `size_backup` gives the USDC, alarm and caps
you would sign. `draft_protection` pre-fills the protect form. Claude decides what to look at: a 1x backup liquidated, so it
tries 2x; still liquidated, so it turns trims on. It stops once every risky position has a draft, and at most after
8 tool calls or 20 s. Each step streams to the panel as it runs ("Replaying SOL long 9x through Oct 10, 2025 with a 1x
backup� survived."), and the browser re-runs every call itself, so every number on screen is computed locally. Any
sentence of Claude's with a number that no tool returned for that position is dropped. If the agent fails or runs out
of time, the panel shows the deterministic ranking and recommendation instead. **Use this** fills the protect form.
The agent can't sign, holds no key and never touches the keeper or the rescue path: it investigates and drafts, and
you sign.

---

## Judge it in 60 seconds

1. Open **[/sandbox](https://run-talos.vercel.app/sandbox)**. A SOL long, its live price, the alarm line, the
   liquidation line and the backup the program holds.
2. Press **Crash the price**.
3. Watch the rescue as it happens: the keeper sees the alarm, the Solana program checks the price and caps, the USDC
   burns through Circle's CCTP V2 and heads for the trader's Hyperliquid margin. A stopwatch times each step.
4. Click the Solana link. It's a real devnet `rescue` transaction through Circle's real CCTP V2 programs, with every
   guard enforced on-chain.

> **Why the last step says "simulated":** Hyperliquid's testnet drops CCTP deposits. Circle completes the transfer and
> forwards it to Hyperliquid's deposit wallet, but the credit never reaches the HyperCore balance (an open Hyperliquid
> bug: [hyperliquid-dex/node#177](https://github.com/hyperliquid-dex/node/issues/177)). So the sandbox simulates only
> that final credit; the Solana rescue and Circle's burn and forward are real. On mainnet, where the credit works, our
> real Solana → Hyperliquid transfer landed in a perps balance **8.5 s** after the Solana block (see [Proof](#proof)).
> The price is a sandbox mock too: **Crash** sets a devnet mock price that the sandbox build reads in place of Pyth
> (the mainnet build rejects it). The real Pyth path, including stale, wrong-feed and fake price accounts, is covered
> by the LiteSVM program tests.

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
   alarm to a confirmed Solana rescue in **1.0–1.6 s across runs** on devnet. Circle's CCTP V2 fast transfer carries it the rest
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
| The keeper rescues live on devnet                                           | `/sandbox` → Crash                                              | Alarm to confirmed Solana rescue in **1.0–1.6 s across runs**                       |
| Our CCTP burn is byte-for-byte what real Solana → Hyperliquid transfers use | `npm run verify:cctp`                                           | **6/6** recent mainnet transfers match                                              |
| Our sweep matches real Hyperliquid → Solana receives                        | `npm run verify:receive`                                        | **5/5** recent mainnet receives match                                               |
| Every guard holds, and a rescue runs through Circle's real CCTP V2 programs | `npm run build:sandbox && npm run test:program`                 | **47/47** LiteSVM tests on a snapshot of mainnet state                              |
| Keeper, alarm, encoding, sweep, app and CLI logic                           | `npm run test:unit`                                             | **397** unit tests pass                                                             |
| The alarm fires early enough in the Oct 10, 2025 crash                      | `npx tsx sim/oct10-alarm.ts SOLUSDT` (and `BTCUSDT`, `ETHUSDT`) | **375/375** liquidations warned at least 17 s ahead; a rescue needs about 10 s      |
| The rescue saves what parking margin saves, with the money off the exchange | `npx tsx sim/oct10-lanes.ts`                                    | Of 864 positions: no backup 375 liquidated, parked 84, Talos 84, Talos + trim **0** |
| A program can act on Solana perps venues                                    | `npm run cpi-proof`                                             | A program PDA opens a Jupiter Perps position request, 3/3                           |

Transfer speed across 110 real CCTP V2 fast transfers to Hyperliquid: **median 7.4 s, 90% within 8.4 s**. Circle's
forwarder credited the right address in **127 of 127** transfers we checked. A fresh Pyth price tracks Hyperliquid's
mark within **about 0.1%**.

---

## Sources and methods

| Number                                                                                | Source                                                                                                                                                                                                                                                            | Method                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| $19B liquidated on Oct 10, 2025                                                       | [The Defiant, crash autopsy](https://thedefiant.io/newsletter/defi-daily/the-ultimate-10-10-crash-autopsy)                                                                                                                                                        | Secondary source, market-wide figure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| About 20,000 traders via Phantom                                                      | Hyperliquid's public builder-fills archive (`stats-data.hyperliquid.xyz/Mainnet/builder_fills/<builder>/<day>.csv.lz4`), Phantom's builder address from [DefiLlama's adapter](https://github.com/DefiLlama/dimension-adapters/blob/master/factory/hyperliquid.ts) | Unique traders in Phantom's builder fills, Nov 10–23, 2026 (19,915)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 46% liquidated, median position about $500                                            | Hyperliquid info API (`userFills`)                                                                                                                                                                                                                                | **300 traders drawn at random** from those 19,915; read their fills for Nov 10–24, 2026. A liquidation counts when the fill's `liquidation.liquidatedUser` is the trader. 137 of 300 (46%, 95% interval about 40–51%); median liquidated position $494. One bearish 14-day window                                                                                                                                                                                                                                                                          |
| 477-liquidation replay: 76–95% kept alive with a 2x backup, 98% warned a minute ahead | Hyperliquid info API: fills and 1-minute candles                                                                                                                                                                                                                  | **477 real liquidations, Nov 21–24, 2026, from 130 traders** found through recent trades on the 45 most-traded coins, each with a full 24 h follow-up ($1.44M lost, median 20.2x). A backup of k × margin moves the liquidation price by backup / size; "survived" means the next 24 h of 1-minute candles never crossed the new line. 76% uses a conservative margin (the buffer to liquidation), 95% a fuller one (buffer plus maintenance margin). Warning time = since the price crossed an alarm halfway between entry and liquidation (median 5.8 h) |
| 375/375 warned on Oct 10, 864-position lanes                                          | `sim/oct10-alarm.ts`, `sim/oct10-lanes.ts` in this repo                                                                                                                                                                                                           | 1-second prices for SOL, BTC and ETH through the Oct 10, 2025 crash. Run them yourself (see [Build and test](#build-and-test))                                                                                                                                                                                                                                                                                                                                                                                                                             |
| CCTP speed: median 7.4 s, 90% within 8.4 s                                            | Solana chain data + Hyperliquid info API                                                                                                                                                                                                                          | 110 real CCTP V2 fast transfers from Solana to HyperCore sent by others, Nov 21–25, 2026: Solana burn block time to perps-balance credit                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 8.5 s mainnet transfer                                                                | Our own 10 USDC transfer (`npm run test-transfer`, `npm run watch-credit`)                                                                                                                                                                                        | One run, n = 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 1.0–1.6 s alarm to confirmed rescue                                                   | The keeper's own timestamps on devnet (`/sandbox`, live log)                                                                                                                                                                                                      | Range across our devnet runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| $13.4B stablecoins on Solana, about 85% idle                                          | [DefiLlama stablecoins](https://defillama.com/stablecoins/Solana); lending totals from Kamino, Jupiter Lend and DefiLlama pools                                                                                                                                   | Nov 25, 2026. "Idle" is the residual after lending (≈10%), Jupiter Perps' pool (≈2%) and DEX pools (<4%): wallets, exchange and treasury accounts. An estimate, not a measurement                                                                                                                                                                                                                                                                                                                                                                          |
| 5.25M wallets hold USDC on Solana                                                     | Jupiter token API (USDC holder count)                                                                                                                                                                                                                             | Nov 25, 2026                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| $9.3B open interest on Hyperliquid vs $0.07B on Jupiter Perps                         | [DefiLlama open interest](https://defillama.com/open-interest)                                                                                                                                                                                                    | Nov 28, 2026: Hyperliquid Perps $5.1B + trade[XYZ] $4.1B on Hyperliquid L1; Jupiter Perpetual Exchange $0.07B                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 0.1% Pyth vs Hyperliquid mark                                                         | Pyth Hermes + Hyperliquid info API                                                                                                                                                                                                                                | Fresh Pyth prices compared with Hyperliquid's mark (SOL median 0.06%)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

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

**How does Talos make money?**
On mainnet, Talos will take 0.3% of each rescue it executes, with a minimum of $0.25 and a maximum of $25, inside the
same `rescue` instruction. Deposits, idle money and withdrawals stay free. A typical rescue of about $450 (a 2x backup
for the median replayed liquidation) costs about $1.35, against the $105 that liquidation cost. Liquidation-protection
tools on Ethereum charge about the same: DeFi Saver takes 0.05-0.3% per automated action, and Summer.fi takes 0.2% plus
0.05% per trigger. When the backup runs out, the trim order also carries a Talos builder code at 0.05%, Phantom's
rate. Wallets that embed the SDK get half the rescue fee, so a "Protect" toggle earns them money as well as keeping
traders they'd otherwise lose to a liquidation. The fee isn't on devnet yet; today a rescue costs only Circle's fee.

**What if Circle downgrades the fast transfer?**
That happens when the fee offered is too low, so the keeper re-quotes Circle's fee on every rescue, inside the owner's
cap, so the transfer stays fast.

**What if the keeper is down?**
Nothing fires, and you're exactly where you'd be without Talos: your money stays withdrawable in the vault. Because the
program checks the price and fixes the destination itself, opening rescues to many keepers is a direct next step.

**What if Pyth and Hyperliquid disagree on the price?**
We measured a fresh Pyth price within about 0.1% of Hyperliquid's mark. The program allows a tolerance of at most 2%.

**Is this insurance?**
No pool, no premium, no underwriter. It moves your own money between your own accounts by rules you set.

**Doesn't this just help people over-leverage?**
It turns "liquidated by noise" into "survived noise".

**Why wouldn't a wallet just build this?**
They could, and we'd like them to. The program and SDK are open source; any Solana wallet can add a "Protect this
position" toggle with one call.

**In a market-wide crash every long needs its backup at once. Doesn't one shared pot run dry?**
Talos doesn't use a shared pot, by design. We modelled pooling before building: across BTC, ETH and SOL longs, one
shared reserve saves 82% of capital in a calm month but only 1–2% on a day like Oct 10, because everything falls
together. So every reserve is its own program account, tied to one owner, one Hyperliquid address and one market, and
it's sized for that position's own worst move. A market-wide crash can't make positions compete for the same dollars.
The Oct 10 replay is exactly that test: SOL, BTC and ETH, long and short, 864 positions through the same crash, and
Talos with trim lost none. Trim is what keeps the backup small: Talos doesn't need enough money to outlast the crash,
only enough to buy time before it cuts a quarter. When Talos protects positions across several venues (roadmap), each
position keeps its own slice; pooling is used only where it really works, on mixed long/short books, which needed 40%
less capital even on Oct 10.

**Why would someone move money to Solana for this?**
Most don't have to: it's already there. Solana holds about $13.4B of stablecoins, and about 85% of it, roughly $11B,
sits idle in wallets rather than in DeFi. 5.25M wallets hold USDC on Solana. Meanwhile perps trading has moved off
Solana: about $9.3B of open interest on Hyperliquid against about $0.07B on Jupiter Perps. Talos joins the two. The
trader's money rests on Solana and goes to the exchange only for the seconds a rescue needs; when the trade closes it
comes home. Each rescue sends trading collateral _out from_ Solana and brings it back, so Solana becomes the trader's
home account wherever they trade. On top of that, Solana gives the parked backup things an exchange balance can't
offer:

- **It can earn while it waits.** USDC lending on Solana pays about 4.2–4.5% today (Jupiter Lend, Kamino). Margin
  posted to a position earns nothing (roadmap).
- **It can be collateral Hyperliquid won't take.** Hyperliquid's portfolio margin accepts only HYPE and BTC. A Talos
  reserve can hold SOL or JitoSOL behind a short or a hedge, where it rises exactly when the short needs it: a median
  +15% by the time a 3x SOL short hits its alarm (roadmap).
- **One balance backs every venue.** Instead of pre-funding margin on each exchange "just in case", one Solana vault
  sends money to whichever venue needs it.

---

## Path to mainnet

The program is deployed on Solana devnet and the keeper runs live against it. The route itself is proven on mainnet:
our transfer landed in a Hyperliquid perps balance in 8.5 s, and our instruction builder matches real mainnet transfers
byte for byte. Going live is a deploy, not a rewrite:

1. Deploy the mainnet build (already built and tested: it pins Circle's mainnet programs and refuses mock prices).
2. Move the upgrade authority to a multisig, then freeze it.
3. Point the keeper at mainnet RPC and Hyperliquid mainnet. Same code, one config.
4. Open with small caps per reserve, then raise them.

## Roadmap

1. **One vault, every venue.** The same reserve protects positions on Solana perps venues (the Jupiter Perps CPI proof
   already runs) and any venue Circle's CCTP reaches. Solana becomes where perps collateral lives.
2. **The parked backup earns while it waits.** Most of the reserve lent on Solana (Kamino, Jupiter Lend), with an
   instant slice in plain USDC for the first rescue. The keeper pulls the rest back as the position nears its line.
   Margin parked on an exchange can't do this.
3. **The Talos Advisor ships; the MCP server is next.** The advisor agent (above) already reads your account, replays
   the trades a crash would kill and drafts the protection you sign. Next: the same five tools as an MCP server, so any trading
   agent can protect the positions it opens (_"Trading agents open positions. Talos is how they keep them alive."_).
   Then, opt-in: autonomous protection within caps the owner signs, and portfolio-wide pooling. Still never
   auto-signing, and never a chat box in front of the rescue path.
4. **A Talos wallet, non-custodial.** Sign in with a passkey and get a Solana wallet and a Hyperliquid key in one place.
   One setup step instead of two wallets.
5. **"Protect this position" as a Solana Action / Blink**, so any Actions-capable wallet or X post shows the toggle
   with zero integration code.
6. **Permissionless keepers.** The program already checks the price and fixes the destination, so anyone can be allowed
   to trigger a rescue.
7. **Business model: 0.3% per executed rescue** ($0.25 minimum, $25 maximum), taken on-chain in the `rescue`
   instruction and counted inside the owner's caps. Nothing is charged on idle money. Wallets that embed the SDK get
   half, and once keepers are permissionless, part of the fee pays whoever triggers the rescue. Later, a pooled credit
   line replaces the pre-funded backup, priced off live volatility. See "How does Talos make money?" above.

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

## Who built it

Talos is built by [@patrick-steve](https://github.com/patrick-steve), who works where this problem sits: between
crypto and the maths of risk.

- **Web3 developer.** About two years building dApps and protocols, and a winner of the TOKEN2049 Origins hackathon.
- **Operations researcher** at the NUS Institute of Operations Research and Analytics.

Looking at the liquidations, the problem was a classic OR one: keep a buffer alive against random shocks when moving
capital to it takes time and costs money. That's the structure of cash management, inventory with a lead time, and
ruin theory with capital injections. Before writing any code, each of those fields was mapped onto the problem and its
rules were tested on 1-second prices across a normal month and the Oct 10 crash. Two defences came out of it, and
Talos ships both:

1. **Top up, at the right moment, with the right amount.** The alarm comes from barrier and ruin theory: fire when the
   distance to liquidation falls under `max(floor, 20·σ·√(τ + 1 s))`, the worst move expected while the money is in
   flight, with floors calibrated on crash data. Send the backup as one lump rather than a trickle, with one transfer in
   flight at a time. On Oct 10 it saved exactly as many positions as parking the same money on the exchange, while the
   money stayed off it.
2. **Trim when capital runs out.** At 20x in a real crash, no affordable top-up is enough. The research showed that
   cutting 25% at each alarm and topping up 1x margin was one of only two policies that lost no positions in any
   test, including Oct 10 at 20x with 30 s transfers. So Talos tops up first and trims only if the backup runs out.

## Built before vs during the hackathon

The build window was Nov 27–29, 2026. Times below are UTC+8, the timezone of every commit.

- **Before, research (Nov 2026):** transfer-latency measurements across 110 real CCTP transfers, the 477-liquidation
  replay, the operations-research models and crash simulations, the Phantom trader sample, the Pyth-vs-Hyperliquid price
  study, and a first Jupiter Perps CPI test.
- **Before, code (the evening of Nov 26, 20:03–23:42):** this repo was started the night before the build window. The
  first 15 commits, the repo skeleton and pull requests #1–#14, built the first version of the core: the reserve
  account and owner instructions, the alarm engine, the rescue instruction (Pyth check, caps, CCTP V2 burn to
  HyperCore), the sweep back to Solana, the CCTP encoding and verifier scripts, the Oct 10 replays, the keeper's
  watcher and rescue executor, the SDK's `protect` / `onRescue` API, the devnet sandbox build and the owner CLI.
- **During (Nov 27–29):** pull requests #15–#70, 56 reviewed pull requests: the security model, the fee cap and
  later program changes, most keeper and SDK work, and all of the web app, onboarding, Talos agent, dashboard, sandbox
  site, landing page and deploy. Each commit's timestamp is in the git history.

## License

Apache-2.0 ([LICENSE](LICENSE)). Circle's CCTP layouts are from
[circlefin/solana-cctp-contracts](https://github.com/circlefin/solana-cctp-contracts) (Apache-2.0).
