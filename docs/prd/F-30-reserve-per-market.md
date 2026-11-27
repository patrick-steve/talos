# F-30: One reserve per market

**Task:** F-30 · **Depends on:** none · **PR:** <#, filled at ship>

## What it is

Step 3 of the onboarding flow (pick a position to protect) needs this. A trader can protect more than one position on
the same Hyperliquid account. The reserve's address gains the market's Pyth feed id as a seed: `["reserve", owner,
hl_recipient, pyth_feed_id]`, so a SOL long and a BTC short on one account get two reserves, each with its own vault,
alarm and caps.

## Why the system needs it

A reserve protects one market and one side, but its address was `["reserve", owner, hl_recipient]`: one reserve per
account. The onboarding screen lists every open position with a Protect button, and the second Protect would hit
the existing reserve (`protect` threw "protects another coin or side"). The workaround, a second HyperCore address,
is not something a trader does.

## Scope

**In:**

- Program: seeds in `init_reserve`, and the reserve's signer seeds in `withdraw` and `rescue`.
- `update_params` refuses another `pyth_feed_id` with a new error `FeedIdImmutable` (6022, appended so every other
  code keeps its number): the feed is part of the address, so changing it would leave the PDA unable to sign.
- SDK: `reservePda(owner, hlUser, pythFeedId)`, `coinFeed(coin)`, `PYTH_FEEDS` moved to `program.ts` (still exported
  from the index); `getReserve`, `withdraw`, `setPaused` take `coin`; `protect` no longer refuses another coin.
- Owner CLI: `--coin` is required on every command, like `--hl`. Sweep `--to reserve` needs `--coin`.
- Keeper: derives each position's reserve with its coin; config refuses a coin without a feed.

**Out (and where it goes instead):**

- Redeploying devnet and recreating the demo reserve: a deploy step after merge (below), not code.
- Side as a seed: Hyperliquid holds one position per coin per account, so the feed is enough.
- Matching a credit to its own burn (the forward's HyperEVM tx): see Risks.

## Design

The side stays a param, not a seed: one account has at most one position per coin, so (account, coin) names the
position. `MockPrice` (`["mock_price", reserve]`) and CCTP's denylist PDA (`["denylist_account", reserve]`) key on
the reserve address and need no change. Account layout and size are unchanged (264 bytes).

## Plan

1. `programs/talos/src/{lib,errors,state}.rs`: seeds, signer seeds, `FeedIdImmutable` guard.
2. `sdk/src/program.ts`, `sdk/src/index.ts`: `reservePda` with the feed, `coinFeed`, `ERR.FeedIdImmutable`, wrappers.
3. `scripts/src/reserve.ts`, `scripts/src/sweep.ts`: `--coin` everywhere.
4. `keeper/src/{config,hl,main,watch}.ts`: coin in the derivation, coin validated (`Object.hasOwn`).
5. `keeper/src/book.ts` (new), `keeper/src/rescue.ts`: one `AccountBook` per keeper process, shared by every
   Rescuer. A credit row (its hash, else time + type + usdc) is claimed once per address, and a rescue only takes an
   unclaimed row worth between the net and the gross amount, so a BTC rescue can't top up with SOL's credit. The book
   also sums `totalRescued` over the reserves read on an address for the testnet lifetime cap.
6. `sdk/src/index.ts`: `RescueNotice.reserve` and an `onRescue` `reserve` filter.
7. `tests/`: every derivation; new program test (SOL + BTC reserves on one account, each deposits and withdraws),
   `FeedIdImmutable`, seed test with the feed, CLI refusals for a missing, unknown or repeated `--coin`.
8. Docs: `README.md`, `program.md`, `sdk.md`, `owner-cli.md`, `keeper.md`, `security-model.md`, `sandbox.md`,
   `sweep.md`.

## Done when

- [ ] One owner and recipient open a SOL and a BTC reserve; each deposits and withdraws from its own vault
      (`tests/program/owner.test.ts`).
- [ ] `update_params` with another feed fails with `FeedIdImmutable` and leaves the feed as it was.
- [ ] `reservePda` equals `findProgramAddressSync(["reserve", owner, 20 bytes, 32 bytes])` and differs per feed
      (`tests/unit/program-sdk.test.ts`).
- [ ] The CLI refuses a missing, unknown or repeated `--coin` before any I/O (`tests/unit/owner-cli.test.ts`).
- [ ] Two rescues on one address with two credit rows each take their own; with one row only one takes it and the
      other keeps waiting; a row worth more than the rescue is never taken (`tests/unit/keeper-rescue.test.ts`).
- [ ] The testnet lifetime cap counts every reserve the keeper has read on the address.
- [ ] `onRescue` names the reserve and filters by it (`tests/program/sdk.test.ts`).
- [ ] Every existing rescue, sandbox, sweep and SDK suite passes with the new derivation.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `build:sandbox` + `test:program`, `lint:rust`.

## Risks and open questions

- **Devnet redeploy breaks the live demo reserve.** Reserve `4wKXSTDkM9WMZDNAuN2xLxgyWrTkk2YXpaURrUBMvzs9` (owner
  `AYmetXKTX524TtCMu5WLiQ8CAETuaPnoHBWoyoCRtMGF`, recipient `0x4026CBF722Fb71C7aD10112377063F185F3D152b`, SOL; from
  `tasks/05-handoff.md`, confirm with `status` first) was created under the old seeds. After the new program is
  deployed, `withdraw` and `rescue` sign with the new seeds and fail for it, and the keeper derives a different
  address. Runbook, from WSL with the owner key and the devnet env (`docs/owner-cli.md`):
  1. Before deploying, with the CLI on `main`: `npm run reserve -- withdraw <vault USDC> --hl
0x4026CBF722Fb71C7aD10112377063F185F3D152b --send` (about 10.48 USDC).
  2. Deploy the new program (same program id, so no client config changes).
  3. `npm run reserve -- init --hl 0x4026CBF722Fb71C7aD10112377063F185F3D152b --coin SOL --side long --alarm <price>
--keeper <keeper pubkey> --per-rescue 10 --per-hour 10 --shrink --send`, then `deposit` the USDC back.
  4. The keeper config names no reserve address (it derives it from owner, `hlUser` and `coin`): restart it.
- **Credit matching is by address, not by burn.** Reserves on one address share a ledger. The shared claim book stops
  two rescues taking one credit, and the gross-amount bound stops a small rescue taking a bigger sibling's credit, but
  two rescues of similar size landing together can still swap credits (each tops up its position with the other's,
  same total). Matching each credit to its own burn's forward tx on HyperEVM would be strict; follow-up.
- **The testnet cap counts only reserves this keeper has read.** A reserve on the same address that another keeper
  watches, or that this one has not read yet, is missed. Each reserve's backup is read at start and every 15 s, so
  within one keeper the gap is the first seconds after start.
- Mainnet has no reserves, so nothing to migrate there.
