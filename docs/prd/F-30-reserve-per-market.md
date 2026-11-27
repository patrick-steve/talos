# F-30: One reserve per market

**Task:** onboarding flow (step 3, pick a position) · **Depends on:** none · **PR:** <#, filled at ship>

## What it is

A trader can protect more than one position on the same Hyperliquid account. The reserve's address gains the
market's Pyth feed id as a seed: `["reserve", owner, hl_recipient, pyth_feed_id]`, so a SOL long and a BTC short on
one account get two reserves, each with its own vault, alarm and caps.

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

## Design

The side stays a param, not a seed: one account has at most one position per coin, so (account, coin) names the
position. `MockPrice` (`["mock_price", reserve]`) and CCTP's denylist PDA (`["denylist_account", reserve]`) key on
the reserve address and need no change. Account layout and size are unchanged (264 bytes).

## Plan

1. `programs/talos/src/{lib,errors,state}.rs`: seeds, signer seeds, `FeedIdImmutable` guard.
2. `sdk/src/program.ts`, `sdk/src/index.ts`: `reservePda` with the feed, `coinFeed`, `ERR.FeedIdImmutable`, wrappers.
3. `scripts/src/reserve.ts`, `scripts/src/sweep.ts`: `--coin` everywhere.
4. `keeper/src/{config,hl,main,watch}.ts`: coin in the derivation, coin validated.
5. `tests/`: every derivation; new program test (SOL + BTC reserves on one account, each deposits and withdraws),
   `FeedIdImmutable`, seed test with the feed, CLI refusals for a missing, unknown or repeated `--coin`.
6. Docs: `program.md`, `sdk.md`, `owner-cli.md`, `keeper.md`, `security-model.md`, `sandbox.md`, `sweep.md`.

## Done when

- [ ] One owner and recipient open a SOL and a BTC reserve; each deposits and withdraws from its own vault
      (`tests/program/owner.test.ts`).
- [ ] `update_params` with another feed fails with `FeedIdImmutable` and leaves the feed as it was.
- [ ] `reservePda` equals `findProgramAddressSync(["reserve", owner, 20 bytes, 32 bytes])` and differs per feed
      (`tests/unit/program-sdk.test.ts`).
- [ ] The CLI refuses a missing, unknown or repeated `--coin` before any I/O (`tests/unit/owner-cli.test.ts`).
- [ ] Every existing rescue, sandbox, sweep and SDK suite passes with the new derivation.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `build:sandbox` + `test:program`, `lint:rust`.

## Risks and open questions

- **Devnet redeploy breaks the live demo reserve.** Reserve `4wKX…zvs9` was created under the old seeds. After the
  new program is deployed, `withdraw` and `rescue` sign with the new seeds and fail for it, and the keeper derives
  a different address. Before deploying: `withdraw` its USDC with the old program (about 10.48 USDC), deploy, then
  `init` a new SOL reserve for `0x4026…152b` and point the keeper config at it. Same program id, so no client
  config changes.
- Mainnet has no reserves, so nothing to migrate there.
