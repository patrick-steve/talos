# F-32: The app's Solana side

**Task:** F-32 in `tasks/01-implementation.md` · **Depends on:** F-30 (reserve per market), F-31 (`GET /config`) ·
**PR:** <filled at ship>

## What it is

`app/src/solana/`: the module the onboarding page and the dashboard import for everything on Solana. It connects a
wallet (any Wallet Standard wallet: Phantom, Backpack, Solflare), reads the keeper's `GET /config`, creates and funds
a reserve for one position in one signed transaction, lists the wallet's reserves with their vault balances, and
lets the owner withdraw or pause. No pages: F-33 builds onboarding on top of it, F-34 the keeper dashboard.

## Why the system needs it

Until now a reserve could only be made from the owner CLI or the SDK. A trader signing up in the browser needs the
reserve's keeper, program, cluster and feed to come from the keeper they are signing up with, sane caps without
reading program.md, and a clear message when the wallet has no USDC. Users: the trader (F-33's onboarding page).

## Scope

**In:**

- `SolanaProvider`, `ConnectSolana`, `useTalosConfig`, `useProtect`, `useReserves`, `useOwnerActions` (interface
  below), with the logic in pure functions tested in `tests/unit/app-solana.test.ts`.
- A browser `Buffer` for the SDK's Borsh code; Vite `resolve.dedupe` so the SDK and the wallet adapter share one
  `@solana/web3.js`.

**Out (and where it goes instead):**

- Pages, routes, the Hyperliquid side: F-33. Keeper dashboard: F-34.
- Changing a reserve's caps after creation (`update_params`): the owner CLI, or a later feature.

## Design

```ts
SolanaProvider({ children }): JSX.Element
ConnectSolana(): JSX.Element
useTalosConfig(): { config: TalosConfig | null; error: string | null }
useProtect(): { protect(o: { coin; side: "long" | "short"; hlUser: `0x${string}`; liqPx; mark; amountUsdc; shrink })
  : Promise<{ sig; reserve; created; unpaused; alarmMoved; alarmCrossed }>; pending: boolean; error: string | null }
previewAlarm({ coin, side, liqPx, mark }): { alarmPrice: number; alarmCrossed: boolean }
useReserves(owner?: PublicKey | string): { reserves: ReserveView[]; loading; error; refresh(): Promise<void> }
useOwnerActions(): { withdraw(reserve: PublicKey | string, amountUsdc: number): Promise<string>;
  setPaused(reserve: PublicKey | string, paused: boolean): Promise<string> }
```

- **Config.** `GET ${VITE_KEEPER_URL ?? live /api}/config`, fetched once per page and shared (a failed fetch is
  retried by the next caller). The RPC is `VITE_SOLANA_RPC_DEVNET` / `VITE_SOLANA_RPC_MAINNET` for the keeper's
  cluster, else its public RPC; every send first checks the RPC's genesis hash is that cluster's. USDC mint: Circle's
  devnet mint on `devnet`, mainnet otherwise.
- **What the config is trusted with.** Not the program or the feed: `parseConfig` refuses a `programId` other than
  the SDK's `PROGRAM_ID` (a hostile one would have the owner sign init and deposit into another program, which could
  take the deposit) and any market whose coin or feed differs from the SDK's `PYTH_FEEDS` (the feed is a seed, fixed
  for life, and a wrong one fires on another market's price). Every instruction is built with `PROGRAM_ID` and
  `coinFeed(coin)`, whatever the config says. The keeper key **is** taken from the config: that is the keeper the
  trader is signing up with. A wrong key can only mean early, late or no rescues, never funds sent elsewhere (a
  rescue can only pay the reserve's fixed HyperCore address, and only the owner can withdraw). On `testnetHl` the
  address goes through the SDK's `checkRecipient` first (it needs mainnet state, docs/sandbox.md).
- **Protect.** One transaction, after a 50 000 µlamport/CU priority fee: `init_reserve` + `deposit` (SDK
  `initReserveIx`, `depositIx`). If this wallet already has the reserve (same address and market): `set_paused(false)`
  if it was paused (`unpaused: true` in the result), `update_alarm` only when the new alarm is nearer the mark (a
  long's higher, a short's lower; `alarmMoved`), so a top-up never makes a rescue later than the alarm already
  signed, then `deposit`. A reserve for the other side, or naming another keeper, is refused (change it with
  `update_params`). `alarmCrossed` says the mark is already past the alarm, so the keeper may rescue at once;
  `previewAlarm` gives the same before signing. Before signing it checks the wallet's USDC account exists and holds
  the amount, and that it has SOL for the two accounts' rent plus fees. Program errors come back by name
  (`InsufficientReserve (6008)`), a rejected signature as "The wallet did not sign."
- **Params** (`buildReserveParams`, checked against `paramsProblem`, a copy of `ReserveParams::validate`):

| Param                            | Value                                                      | Why                                                                     |
| -------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| `keeper`                         | from `/config`                                             | the keeper the trader signs up with                                     |
| `pyth_feed_id`                   | `coinFeed(coin)`, which `/config` must match               | the SDK's own feed; unknown coins are refused                           |
| `alarm_price_e8`                 | `round(alarmPriceFromLiq(side, liqPx, floorFor(coin)) e8)` | long `liq / (1 - floor)`, short `liq / (1 + floor)`; keeper re-aims it  |
| `max_per_rescue`, `max_per_hour` | the deposit D; D + min(fee cap, ceil(5% of D)) since F-41  | one lump rescue and its fee in an hour; it can't pay more than it holds |
| `cooldown_secs`                  | 30                                                         | one rescue in flight (≥ 10)                                             |
| `max_fee_cap`                    | 500 000 (0.5 USDC)                                         | worst-case fast fee (≤ 2 USDC)                                          |
| `price_tolerance_bps`            | 50                                                         | Pyth vs venue gap (≤ 200)                                               |
| `max_price_age_secs`             | 60                                                         | fresh price only (5..120)                                               |
| `keeper_alarm_move_bps`          | 1000                                                       | keeper drift band 10% an hour (≤ 2000)                                  |
| `shrink_opt_in`                  | as given                                                   | opt-in                                                                  |

The floors are `FLOORS` in `sdk/src/alarm.ts` (SOL 1.4%, BTC 1.0%, ETH 1.5%, others 2%). `mark` is used to refuse
a misread position (a long's liquidation at or above the mark, a short's at or below). USDC amounts round to the
nearest base unit; a deposit that rounds to 0 is refused.

- **Reserves.** `getProgramAccounts` on `PROGRAM_ID`: 264-byte accounts with the `Reserve` discriminator and
  `owner` at offset 8, decoded with `decodeReserve`, vault balances in one `getMultipleAccountsInfo`, the coin from
  the config's feed list. Loaded when the owner and config are ready; `refresh()` reloads; only the latest request
  may write, so a slow answer for a previous owner never shows.
- **Withdraw** reads the reserve (it must be a Talos account owned by this wallet), uses its own mint, and prepends an
  idempotent create of the owner's token account, so a closed account does not strand funds.
- **Browser safety.** The module imports `sdk/src/program.ts` and `alarm.ts`, never the SDK index (its `sweep.ts`
  needs `node:crypto`). `buffer.ts` sets `globalThis.Buffer` from the `buffer` package before the SDK evaluates.
  The SDK is unchanged, so keeper, CLI and tests are untouched.
- **Look.** Our own button on the tokens; wallet-adapter's modal keeps its layout stylesheet, re-coloured in
  `solana.css`.

Files: `app/src/solana/{index.ts, buffer.ts, config.ts, params.ts, chain.ts, hooks.ts, SolanaProvider.tsx,
ConnectSolana.tsx, solana.css}`, `app/vite.config.ts`, `app/src/vite-env.d.ts`, `app/package.json`.

## Plan

1. `app/package.json`: `@solana/web3.js`, `@solana/spl-token`, `@solana/wallet-adapter-{base,react,react-ui}`,
   `buffer`.
2. `params.ts`, `config.ts`: the pure parts, with `tests/unit/app-solana.test.ts`.
3. `chain.ts`: protect, list, withdraw, pause over an `Rpc` (the Connection calls it uses) and a wallet, with
   `tests/unit/app-solana-chain.test.ts` on a fake RPC and wallet.
4. `hooks.ts`, `SolanaProvider.tsx`, `ConnectSolana.tsx`, `solana.css`, `index.ts`.

## Done when

- [x] The params are inside every `validate` limit, and `paramsProblem` catches each rule (`app-solana.test.ts`).
- [x] The first alarm equals the SDK formula at the market floor, on both sides (`app-solana.test.ts`).
- [x] USDC rounding to base units, and bad amounts refused (`app-solana.test.ts`).
- [x] A missing USDC account, a short balance and missing rent each give a clear message (`app-solana.test.ts`).
- [x] `/config` parsing refuses another program, feed, unknown coin or a non-key; market lookup; RPC choice.
- [x] The money path on a fake RPC and wallet (`app-solana-chain.test.ts`): instruction order and discriminators,
      every Talos instruction to `PROGRAM_ID`, a hostile config never reaching the wallet, the PDA seed and the
      init argument carrying the same feed, paused and keeper cases on top-up, the alarm only moving toward the mark,
      the funds, cluster and recipient refusals, `withdrawFrom`'s idempotent account create first, the list filters.
- [x] Checked by hand against devnet with a throwaway harness (removed): `useReserves` listed and decoded a real
      owner's four reserves with balances; `protect` with a fake signer built both transactions (new reserve, and
      top-up of an existing one) and both passed `simulateTransaction`; an empty wallet got the no-USDC message.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- Public mainnet RPC rate-limits `getProgramAccounts`; set `VITE_SOLANA_RPC_MAINNET` for mainnet.
- The app type-checks the SDK against its own `@solana/web3.js`; it works because both trees hold the same version.
  If they drift, `tsc` will say so (two `PublicKey` declarations).
- A top-up of an existing reserve keeps its old caps: a larger second deposit is still capped per rescue at the
  first amount. Fixing that needs `update_params` in the same transaction; left for the dashboard. (Done in
  [F-41](F-41-topup-caps-connect-timeout.md).)
