# SDK: what a wallet calls

`@talos/sdk` is the layer a wallet uses to add a "Protect this position" toggle. Code:
[`sdk/src/index.ts`](../sdk/src/index.ts). Tests: [`tests/program/sdk.test.ts`](../tests/program/sdk.test.ts), which
runs the snippet below verbatim in LiteSVM against Circle's real mainnet CCTP V2 programs, through a real rescue.

The SDK never signs. Every call either builds `TransactionInstruction`s for the wallet to sign or reads state. It also
re-exports the lower layers: `program.ts` (instruction builders, decoders), `cctp.ts`, `alarm.ts` and `sweep.ts`.
It is consumed from source (`sdk/package.json` exports `./src/index.ts`; the repo's `tsconfig.json` maps
`@talos/sdk` to it). There is no build step and no npm release.

## The integration

You supply `connection` (a web3.js `Connection`), `wallet` (anything with `publicKey` and `sendTransaction`), the
trader's HyperCore address `hlUser`, the `keeper` public key and a `notify` callback.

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

## `protect(conn, opts)`

`conn` only needs `getAccountInfo`. Returns `{ reserve, vault, alarmPrice, created, instructions }`.

- If the reserve does not exist yet: `init_reserve` (caps, alarm, keeper, recipient) and `deposit`; `created` is true.
- If it exists: the owner's `update_alarm` to the new liquidation price, and `deposit`; `created` is false. The caps
  and keeper are left alone (change those with `updateParamsIx`). There is one reserve per (owner, hlUser, coin), so
  a second market on the same account gets its own reserve. It throws if the existing reserve protects the other side.

Throws on a coin without a feed in `PYTH_FEEDS`, and on a `liqPx` or `depositUsdc` that is not positive.

| Option          | Required | Meaning                                                                       |
| --------------- | -------- | ----------------------------------------------------------------------------- |
| `owner`         | yes      | The trader's Solana wallet; signs, and is the only one who can withdraw.      |
| `hlUser`        | yes      | HyperCore address. Part of the reserve's address, so it can never change.     |
| `coin`          | yes      | `SOL`, `BTC` or `ETH` (any case).                                             |
| `side`          | yes      | `"long"` or `"short"`.                                                        |
| `liqPx`         | yes      | Current liquidation price; sets the initial alarm.                            |
| `keeper`        | yes      | The keeper key allowed to trigger rescues. It can send USDC only to `hlUser`. |
| `depositUsdc`   | yes      | USDC moved from the owner's associated token account into the vault.          |
| `perRescueUsdc` | no       | Cap per rescue.                                                               |
| `perHourUsdc`   | no       | Cap per fixed one-hour window (it opens at a rescue; see security-model.md).  |
| `shrink`        | no       | Opt in to "shrink 25% instead of liquidation" when the reserve runs out.      |
| `maxFeeUsdc`    | no       | Cap on the fast-transfer fee per rescue.                                      |
| `mint`          | no       | USDC mint; default mainnet. Pass `USDC_MINT_DEVNET` on devnet.                |
| `programId`     | no       | Talos program; default `PROGRAM_ID`.                                          |

Defaults (`DEFAULTS` in the code, plus the two derived from the deposit):

| Param                | Default                                          | Why                                                                   |
| -------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| `alarmPriceE8`       | `alarmPriceFromLiq(side, liqPx, floorFor(coin))` | Floor distance from [alarm.md](alarm.md); the keeper re-aims it after |
| `maxPerRescue`       | the deposit                                      | One lump rescue (partial top-ups lose)                                |
| `maxPerHour`         | 2 × per-rescue                                   | Bounds a stolen keeper key to two rescues an hour                     |
| `priceToleranceBps`  | 50                                               | Pyth vs venue mark gap                                                |
| `maxPriceAgeSecs`    | 60                                               | Fresh price only                                                      |
| `cooldownSecs`       | 30                                               | One rescue in flight (fast transfer ~7 s plus credit)                 |
| `maxFeeCap`          | 0.5 USDC                                         | Worst-case fast-transfer fee per rescue                               |
| `keeperAlarmMoveBps` | 1000                                             | Keeper may move the alarm at most 10% from its anchor per hour        |
| `shrinkOptIn`        | false                                            | Shrink is opt-in                                                      |

## `getReserve(conn, owner, hlUser, coin, { programId? })`

Returns `{ address, vault, vaultUsdc, account }` or `null` if this owner never protected this address and coin.
`account` is the decoded on-chain `Reserve` (params, paused flag, rate-limit window, rescue count and total).

## `withdraw({ owner, hlUser, coin, amountUsdc, mint?, programId? })`

One instruction moving USDC from the vault back to the owner's associated token account. Owner only, and it works
while paused, so pausing never locks the trader's money.

## `setPaused({ owner, hlUser, coin, paused, programId? })`

One instruction that stops (or resumes) rescues. Deposits and withdrawals still work.

## `onRescue(conn, cb, { hlUser?, reserve?, programId? })`

Subscribes to the program's logs (`onLogs`, `confirmed`), skips failed transactions, decodes each `RescueSent` event
and calls `cb` with `{ signature, reserve, hlRecipient, amountUsdc, maxFeeUsdc, price, alarmPrice, rescueCount }`.
With `hlUser` it only reports rescues to that address, and with `reserve` only that reserve's: one address can have a
reserve per market, so `reserve` tells a SOL rescue from a BTC one. Returns a function that removes the subscription.

Websocket log subscriptions can drop messages under load. That is fine for a notification, but not for accounting:
the keeper's event stream ([keeper.md](keeper.md)) and the chain itself are the record.

## `checkRecipient(hlUser, { testnet, fetch? })`

Asks the Hyperliquid mainnet info endpoint for `userRole`. On testnet a `missing` address is `ok: false`, since Circle
drops credits to it silently ([sandbox.md](sandbox.md#recipient-must-exist-on-hyperliquid-mainnet)); a failed request
throws.

## `PYTH_FEEDS`

Hex Pyth feed ids for `SOL`, `BTC` and `ETH`, the markets whose alarm floors are calibrated. Source:
[pyth.network/developers/price-feed-ids](https://pyth.network/developers/price-feed-ids) (`Crypto.SOL/USD`,
`Crypto.BTC/USD`, `Crypto.ETH/USD`).

## `coinFeed(coin)` and `reservePda(owner, hlUser, pythFeedId, programId?)`

`coinFeed` returns the 32-byte feed id for a supported coin (any case) and throws for any other. `reservePda` derives
the reserve's address from `["reserve", owner, hl_recipient, pyth_feed_id]`: one reserve per owner, HyperCore
address and market, so `reservePda(owner, hlUser, coinFeed("BTC"))` is a different reserve from the SOL one.
