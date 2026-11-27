# Security model

What the Talos program (`programs/talos`) guarantees, what it trusts, and what a stolen keeper key could and couldn't
do. It is **unaudited hackathon code**. Every guard below names the check in the code and the LiteSVM test that
proves it (`npm run test:program`, against Circle's real CCTP V2 programs).

## The trigger model

The program can't read Hyperliquid, so it can't see a position's liquidation price. Instead:

1. When protecting a position, the **owner** stores the market (Pyth feed id), the side (long or short) and an
   **alarm price**: the price at which the reserve may fire. The SDK computes it from the alarm rule in
   [alarm.md](alarm.md); the owner signs it.
2. The liquidation price moves when the position is resized, funded or rescued, so the **keeper may move the alarm**,
   but only within `keeper_alarm_move_bps` of its anchor per hour (the owner picks it, at most 20%,
   `MAX_KEEPER_ALARM_MOVE_BPS`; the SDK default is 10%) and at most every 30 s (`KEEPER_ALARM_UPDATE_INTERVAL_SECS`).
   The anchor is the alarm when the keeper's hourly window (`ALARM_WINDOW_SECS`) started, so steps don't add up
   within it. The owner can set any valid alarm, and a new alarm re-anchors.
3. `rescue` only succeeds if a **fully verified Pyth price**, at most `max_price_age_secs` old (5 to 120 s), for
   **that** feed, has crossed the alarm, within `price_tolerance_bps` (at most 2%) to allow for the gap between Pyth
   and Hyperliquid's mark price.

Bounds are in [`constants.rs`](../programs/talos/src/constants.rs) and are checked on every write of the owner's
parameters (`ReserveParams::validate` in [`state.rs`](../programs/talos/src/state.rs), error `InvalidParams`; test
"init_reserve rejects each out-of-bounds parameter").

## Who can do what

Errors are `ReserveError` variants from [`errors.rs`](../programs/talos/src/errors.rs) unless marked as an Anchor
constraint. Instructions are in [`lib.rs`](../programs/talos/src/lib.rs). Tests are in
[`tests/program/`](../tests/program/).

| Actor                   | Can                                                                                                        | Can't                                                                                                                                | Guard                                                                                                                                                        | Test                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner                   | create the reserve, deposit, withdraw (even while paused), change caps and keeper, pause, set any alarm    | change the HyperCore recipient or the market's Pyth feed (both are part of the reserve's address), set parameters outside the bounds | `has_one = owner` on every owner instruction; `InvalidRecipient`, `FeedIdImmutable`, `InvalidParams`, `ZeroAmount`, `InsufficientReserve`                    | owner.test.ts: "init_reserve rejects a zero recipient and a non-USDC mint", "update_params and set_paused: owner only, params validated" (another feed: `FeedIdImmutable`), "withdraw: owner only, within the vault, to their own token account, even while paused" |
| Keeper                  | call `rescue` within the caps once the price has crossed; nudge the alarm                                  | withdraw, deposit, change caps, keeper or recipient, pause or unpause, pick the destination                                          | `NotKeeper`; owner instructions refuse it (`has_one`); `AlarmMoveTooLarge`                                                                                   | rescue.test.ts: "rescue refuses a stranger and a replaced keeper"; owner.test.ts: "update_params and set_paused: owner only, params validated", "update_alarm: keeper stays within the band and interval; owner sets any alarm"                                     |
| Stranger                | read the reserve; submit someone's already-attested Circle receive (it can only mint to the named account) | deposit, withdraw, rescue, move the alarm, change anything                                                                           | `has_one = owner`, `NotKeeper`, `NotOwnerOrKeeper`                                                                                                           | owner.test.ts: "deposit moves USDC into the vault; zero and strangers are refused"; rescue.test.ts: "rescue refuses a stranger and a replaced keeper"                                                                                                               |
| Circle (CCTP V2)        | burn on Solana, attest, forward the USDC to HyperCore                                                      | be swapped for another program by the keeper                                                                                         | both Circle program ids pinned in `Rescue` accounts: `WrongProgram`; Circle validates its own PDAs                                                           | rescue.test.ts: "rescue rejects a substituted CCTP program", "a valid rescue burns through Circle's real CCTP V2 to the forwarder with the on-chain hook"                                                                                                           |
| Pyth                    | supply the price that unlocks a rescue                                                                     | unlock it with a stale, wrong-feed or partially verified update; be faked by another account owner                                   | [`pyth.rs`](../programs/talos/src/pyth.rs): owner = Pyth receiver, discriminator, `PriceNotFullyVerified`, `WrongPriceFeed`, `StalePrice`, `AlarmNotCrossed` | rescue.test.ts: "rescue rejects stale, wrong-feed, partially verified and fake price accounts", "rescue refuses a price above the alarm plus tolerance"                                                                                                             |
| Agent key (Hyperliquid) | trade the account (shrink) and add isolated margin                                                         | withdraw or send funds away (documented Hyperliquid behaviour, see below)                                                            | Hyperliquid's agent rules, not this program                                                                                                                  | tested on testnet, Nov 27: adds isolated margin (liquidation 66.81 → 60.23), cannot withdraw, usdSend or agentSendAsset away ([keeper.md](keeper.md#first-run-nov-27-2026))                                                                                         |

## The destination is fixed on-chain

The reserve is the PDA `["reserve", owner, hl_recipient, pyth_feed_id]`, so the HyperCore recipient (and the
market) is part of its address and no instruction can change it. In `rescue` the program itself builds the CCTP hook
(the recipient and perps dex), `mintRecipient` (the CctpForwarder) and `destinationCaller` ([`cctp.rs`](../programs/talos/src/cctp.rs)); the keeper
passes only `amount` and `max_fee`. A stolen keeper key can't send the principal anywhere else; the only other place
money goes is Circle's fee, bounded below (test "a valid rescue burns
through Circle's real CCTP V2 to the forwarder with the on-chain hook"). Byte layout: [cctp.md](cctp.md).

## The fresh-price rule

`rescue` reads a Pyth `PriceUpdateV2` account owned by the Pyth receiver program, with the right discriminator, full
verification, this reserve's feed id, a publish time no older than `max_price_age_secs`, and a price past the alarm
(within the tolerance). Each failure has its own error (rescue.test.ts: "rescue rejects stale, wrong-feed, partially
verified and fake price accounts").

## Caps, window and cooldown

- **Per rescue:** `amount <= max_per_rescue` (`OverRescueCap`) and never more than the vault holds
  (`InsufficientReserve`).
- **Hourly window:** at most `max_per_hour` of `amount` plus `max_fee` in one window. The window opens with a
  rescue and resets `RESCUE_WINDOW_SECS` (3,600 s) later (`OverHourlyCap`). It is a fixed window, not a rolling one, so up to twice
  `max_per_hour` can go out across a window boundary.
- **Cooldown:** at least `cooldown_secs` between rescues (10 s minimum), so one transfer is in flight at a time
  (`Cooldown`).
- **Fee:** `max_fee <= max_fee_cap` and `< amount` (`FeeTooHigh`); `max_fee_cap` is at most `MAX_FEE_CAP` = 2 USDC.
  Circle may keep up to `max_fee` of each burn, so without the cap a keeper could burn the vault in fees. The fee is
  also at most `MAX_FEE_BPS_OF_AMOUNT` = 5% of `amount` (`FeeOverAmountShare`), far above Circle's real fast fee
  (1 bp plus about 0.25 USDC forward fee, [cctp.md](cctp.md)) for any rescue from about 6 USDC up.

Tests: rescue.test.ts "rescue enforces the per-rescue cap, the fee cap and a non-zero amount", "rescue rate
limits: cooldown, hourly window and its reset, vault balance", "rescue refuses a max_fee over 5% of the amount" and
"rescue counts max_fee in the hourly cap".

## Pause

`set_paused` (owner only) stops `rescue` (`Paused`). `withdraw` has no pause check: the owner can always take the
money out. There is no admin key. Tests: rescue.test.ts "rescue is refused while paused"; owner.test.ts "withdraw:
owner only, within the vault, to their own token account, even while paused"; sdk.test.ts "setPaused pauses; withdraw
takes the last 10 USDC back while paused".

## If the keeper's key is stolen

The worst case: the attacker can

- move the alarm toward the market, but at most `keeper_alarm_move_bps` (b) from its anchor per window. Chained
  steps can't add up inside a window; at the edge of two windows they can, so the worst case in any 60 minutes is
  (1+b)²−1 up or 1−(1−b)² down (21% / 19% at the 10% default, 44% / 36% at the 20% maximum), then a further factor
  of (1±b) per hour. An alarm further from the market than that holds a stolen key back for hours, not minutes, which is time to
  pause. Once the market is inside the band the keeper can still fire early; the hard limits are the fixed
  destination, the caps, the cooldown and pausing. The USDC goes, within the caps, **only to the owner's own HyperCore
  address**. Tests: owner.test.ts "keeper drift is bounded per hour from the anchor", "owner alarm writes are
  unrestricted and re-anchor the keeper's band";
- lose part of each rescue to Circle fees instead of margin. The fee is at most 5% of what the rescue moves, and
  amount plus fees stays within `max_per_hour`, so fees are at most 500 / 10,500 (about 4.8%) of `max_per_hour` per
  window (twice that across a window boundary), until the owner pauses. The other 95% still lands in the owner's
  HyperCore balance.

They can't send the principal anywhere else, withdraw, change the recipient, caps or keeper, or pause and unpause.
The owner fixes it with `update_params` (new keeper) or `set_paused`, then withdraws.

## The agent key

On Hyperliquid the keeper uses an agent key the trader approves. Hyperliquid documents that an agent can trade and
move margin but can't sign user-signed actions such as withdrawals and transfers. The keeper uses it to add isolated
margin and, only with `shrink_opt_in`, to shrink the position by 25% ([keeper.md](keeper.md)). A stolen agent key
could trade the account badly: that is the trust ask. `shrink_opt_in` only limits what the keeper's own code does
(`keeper/src/rescue.ts`); it does not stop a stolen agent key from trading. Hyperliquid documents that the trader can
revoke an agent at any time and that an agent approval expires after at most 180 days. `npm run agent-check` ran on the
testnet on Nov 27, 2026: the agent added 1 USDC of isolated margin and Hyperliquid moved the liquidation price from
66.81 to 60.23, and its `withdraw3`, `usdSend` and `agentSendAsset` to a stranger were all refused
([keeper.md](keeper.md#first-run-nov-27-2026)).

## The agent store

A keeper with sign-up on ([keeper.md](keeper.md#sign-up)) holds one agent key per trader, in one file encrypted with
AES-256-GCM under `TALOS_AGENT_STORE_KEY`. The file alone is useless; the file and the store key together are every
trader's agent key at once. With them an attacker can do what an agent can on each of those Hyperliquid accounts:
trade, including opening and closing positions badly, and move margin within the account. They cannot withdraw,
`usdSend` or `agentSendAsset` the funds away (tested above), and they get nothing on Solana: the agent keys are not the
keeper's Solana key, which is a separate file ([If the keeper's key is stolen](#if-the-keepers-key-is-stolen)).

What limits it: every agent expires (180 days at most, as approved; one approved without an expiry is refused), each
trader can revoke theirs on Hyperliquid at any time (the keeper notices on its next failed agent call), and the store
key lives only in the keeper's environment, never in git or the file. Pending agents are derived from the store key
and never written, so the file holds only agents a trader approved.

**Consent is per Solana owner.** Anyone can open a reserve that names any HyperCore address and this keeper. Without
a check the keeper would act with that trader's agent for a stranger's reserve and, with `shrink_opt_in`, trim the
trader's position. So each agent is derived for one (address, owner) pair, the trader approves that agent from their
own address (checked with `extraAgents` on Hyperliquid), and discovery watches a reserve only when its owner is the
owner the stored agent was approved for. No extra signature: approving that agent is the consent. What it does not do: hardware isolation. A compromised keeper host is a compromised store.

## Judge sandbox (devnet only)

The `sandbox` cargo feature implies `devnet` (devnet USDC mint, testnet forwarder), so a sandbox build can't be
compiled against mainnet USDC. It adds `sandbox_set_price`: the reserve's owner or keeper stores a mock price for
**that reserve**, and `rescue` accepts it instead of Pyth. Every other guard still applies, and another reserve's mock
price is refused (sandbox.test.ts: "crash then rescue: real devnet CCTP burn to the testnet forwarder, with every
limit still applied", "another reserve's mock price can't trigger this reserve"). The mainnet build compiles the
instruction but it always fails `SandboxOnly`, and a program-owned mock account fails the Pyth owner check
(sandbox-off.test.ts: "mainnet build: sandbox_set_price fails SandboxOnly and a MockPrice can't trigger a rescue").
See [sandbox.md](sandbox.md).

## Sweep back

Withdrawing from HyperCore is a Hyperliquid **user-signed** action (`sendToEvmWithData`), so only the trader's own key
can start it, never the agent key. Circle sets the CCTP destination caller to zero, so anyone may submit the Solana
side, but the USDC can only mint to the token account named in the burn. A relayer normally does this;
`npm run sweep` waits 45 s and then relays itself as a fallback. Replaying a received message fails on the used-nonce
PDA (sweep-receive.test.ts: "a 25 USDC receive mints to the trader and creates the used-nonce PDA"). See
[sweep.md](sweep.md).

## Limits (said plainly)

- **Unaudited.** Use small amounts.
- **Upgrade authority:** during the hackathon the deployer holds the program's upgrade authority, so the deployer
  could replace the logic. Before real use it should be frozen or moved to a multisig.
- **Failed forward:** if Circle's forward from HyperEVM to HyperCore fails, there is no documented refund path.
- **Fast allowance:** Circle's fast-transfer allowance can run out; the burn then runs as a standard transfer
  (about 28 s on Solana instead of seconds), as it does when `maxFee` is below the fast fee ([cctp.md](cctp.md)).
- **Fees from a stolen keeper:** a stolen keeper key can turn up to 5% of each rescue, about 4.8% of `max_per_hour`
  per window, into Circle fees until the owner pauses (see above).
- **Alarm drift band:** the hourly band is fixed, not rolling, so a stolen keeper key gets up to two bands back to back
  at a window edge (above). The same band also binds an honest keeper: if the liquidation price moves more than b in
  an hour, the keeper's alarm lags it until the next window, or until the owner (or `protect`) sets the alarm.
- **Agent store:** a keeper with sign-up holds every trader's agent key in one encrypted file; with the store key,
  that is trading (not withdrawal) access to all of them until they expire or are revoked ([above](#the-agent-store)).
- **Keeper down:** the alarm and the rescue both depend on the keeper. If it is down, nothing fires.
- **Price gap:** Hyperliquid liquidates on its own mark price; Pyth can differ, which is what the tolerance is for.
- **Jurisdiction:** whether the trader may use Hyperliquid at all depends on where they live.
