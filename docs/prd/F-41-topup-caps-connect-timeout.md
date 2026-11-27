# F-41: Top-ups raise the caps, and a wallet connect can't hang forever

**Task:** live-run fixes after F-39 · **Depends on:** F-32, F-36, F-37, F-39 · **PR:** <filled at ship>

## What it is

Two fixes. A top-up of an existing reserve now raises its per-rescue and per-hour caps to the whole new backup, in the
same transaction, so a 2 USDC reserve topped up to 4 can send 4 in one rescue. The dashboard offers the same fix for a
reserve whose caps are already under its backup ("Raise caps to backup"). And a Solana or EVM wallet connect that the
wallet never answers ends after 45 s with a plain message and a way to try again.

## Why the system needs it

A new reserve's caps are its first deposit (F-32: one lump rescue, at most the deposit an hour). The top-up path sent
only `set_paused` / `update_alarm` / `deposit`, so the caps stayed at the first deposit and every later USDC sat in the
vault out of the keeper's reach for a single rescue. Separately, a locked or closed Phantom never answers wallet-adapter's
connect: the button showed "Connecting…" forever and wallet-adapter blocked any retry while its promise hung.

## Scope

**In:**

- `fullBackupCaps` and `capsFor` (pure) in `app/src/solana/params.ts`: per-rescue the backup, per-hour the backup
  plus its fee room; `capsFor` only raises, never lowers, and is null when both cover it.
- New reserves get the same caps from the start: `buildReserveParams` uses `fullBackupCaps` (per-rescue D, per-hour
  D + min(fee cap, ceil(5% of D))), so a fresh reserve is never offered a raise. This changes F-32's per-hour = D.
- `protect` (top-up path) and a new `raiseCaps` in `app/src/solana/chain.ts`; `capsRaised` in `ProtectResult`;
  `raiseCaps(reserve)` in `useOwnerActions`.
- The dashboard card's "Caps: X per rescue (backup Y)" line and "Raise caps to backup" button; `/app`'s done screen
  says "Caps raised to X USDC per rescue".
- `app/src/connect-timeout.ts`: `CONNECT_TIMEOUT_MS` (45 s), the message, `startConnectTimer`, `withConnectTimeout`.
  Solana: `SolanaProvider` watches `connecting`. EVM: `connectEvm`'s `eth_requestAccounts`.

**Out:** lowering caps after a withdraw (the vault can't send more than it
holds anyway); changing trims on a top-up (it stays as the first deposit set it, and the done screen says so).

## Design

**Top-up instructions**, one transaction, priority fee first, in this order:

| Case                             | Talos instructions                         |
| -------------------------------- | ------------------------------------------ |
| within the caps, alarm not safer | `deposit`                                  |
| within the caps, alarm safer     | `update_alarm`, `deposit`                  |
| past a cap, alarm not safer      | `update_params` (current alarm), `deposit` |
| past a cap, alarm safer          | `update_params` (new alarm), `deposit`     |
| paused, plus any of the above    | `set_paused(false)` first, then as above   |

With backup B = vault balance + deposit (base units) and fee room f = min(`max_fee_cap`, ceil(B × 500 / 10 000)), the
caps a full-backup rescue needs are `max_per_rescue` B and `max_per_hour` B + f: the program counts amount + `max_fee`
against the hourly cap, and `max_fee` is at most 5 % of the amount and at most the fee cap. "Past a cap" means either
current cap is below that. The `update_params` is the account's own `ReserveParams` (keeper, feed, side, tolerance, age,
cooldown, fee cap, keeper move, trims) with `max_per_rescue = max(current, B)` and `max_per_hour = max(current, B + f)`,
checked by the same `paramsProblem` mirror of `validate`. It carries the alarm, so there is never a second alarm instruction. When the safe
rule does not move the alarm it keeps the current one: `update_params` re-anchors the keeper's alarm band only when the
alarm changes (`lib.rs`), so an unchanged alarm re-anchors nothing. The feed is unchanged, so `FeedIdImmutable` can't
fire. Order on chain doesn't matter (`deposit` checks no cap or pause, `update_params` reads no vault); deposit last
keeps the money move after every params change, as before.

**What a full-backup rescue sends now.** The keeper (`keeper/src/rescue.ts`) sends amount = min(vault, per-rescue,
hourlyLeft − feeRoom) with feeRoom = min(fee cap, ceil(hourlyLeft × 500 / 10 500)). In a fresh window hourlyLeft = B + f,
and feeRoom ≤ f in both cases (when f = ceil(B/20), ceil((B + f)/21) ≤ f because B ≤ 20·ceil(B/20); when f is the fee
cap, feeRoom ≤ the fee cap), so hourlyLeft − feeRoom ≥ B and amount = B: the whole backup in one rescue, for example
4 USDC with a 4.2 USDC hourly cap. Before, per-hour = B gave amount = B − ceil(B/21), about 95 %. A unit test checks
this against the keeper's formula for several backups and fee caps.

`raiseCaps` sends `update_params` alone with the current alarm. It refuses when the caps already cover the backup, when
the wallet isn't the owner, and when the reserve names another keeper than the config's (as `protect` does); the
dashboard then hides the button and says why.

**Stale reads.** Both paths build `update_params` from a read, then wait for the wallet. The keeper may move the alarm
in that time (every 30 s at most); sending the old alarm back would undo it, re-anchor the band to it and lock the
keeper out for 30 s. Since F-39 the app sends the signed transaction itself, so after the signature `send` runs a check
that re-reads the reserve and drops the signed transaction unsent if its params (any field) or `last_alarm_update_ts`
changed: "The keeper just moved your alarm. Nothing was sent; try again." Transactions without `update_params` skip it.

**Connect timeout.** wallet-adapter's connect promise is internal (the modal calls `select`; the provider connects in an
effect) and its `isConnectingRef` blocks every retry until that promise settles. So `SolanaProvider` renders a
`WatchConnect` child that starts `startConnectTimer` whenever `useWallet().connecting` turns true and cancels it when it
turns false. On timeout it removes the stored wallet name (so a remount doesn't auto-connect into the same hang), sets
`timedOut` in a context above the wallet provider, and bumps the `WalletProvider`'s `key` to remount it fresh.
`ConnectSolana` shows the message, plus "If you approved just now, press Try again.", and a "Try again" button that
opens the picker. The EVM side wraps
`eth_requestAccounts` in `withConnectTimeout`; the wallet's own errors pass through so `plainError` still reads their
EIP-1193 codes.

## Plan

1. `app/src/solana/params.ts`: `capsFor`.
2. `app/src/solana/chain.ts`: vault read, the `update_params` branch, `capsRaised`, `raiseCaps`.
3. `app/src/solana/hooks.ts`: `raiseCaps` in `useOwnerActions`.
4. `app/src/dashboard/Dashboard.tsx` (via `solana-port`'s `capsFor`, `ReserveView.vaultUnits`): the caps line, the
   button, the other-keeper reason.
5. `app/src/onboard/Onboard.tsx`: the done-screen sentence.
6. `app/src/connect-timeout.ts`, `app/src/solana/SolanaProvider.tsx`, `ConnectSolana.tsx`, `solana.css`,
   `app/src/hl/venue.ts`: the timeouts.
7. Tests: `tests/unit/app-solana-chain.test.ts`, `app-connect-timeout.test.ts`.

## Done when

- [x] A top-up past the caps adds one `update_params` whose bytes equal the SDK encoding of the current params with
      only the caps changed (keeper, feed, side and the rest identical): `app-solana-chain.test.ts`.
- [x] With a safer alarm, that one `update_params` carries it and no `update_alarm` is sent.
- [x] A top-up within the caps adds nothing; a paused reserve sends `set_paused`, `update_params`, `deposit`.
- [x] Caps never go down: a higher per-hour cap is kept.
- [x] Per-hour is backup + min(fee cap, ceil 5 %), and the keeper's amount formula then sends the whole backup.
- [x] A new reserve gets those caps at creation, and `capsFor` on it is null: `app-solana.test.ts`, the new-reserve
      chain test.
- [x] `raiseCaps` sends `update_params` alone and refuses when the caps cover the backup, the wallet isn't the owner, or
      the reserve names another keeper.
- [x] A reserve changed between the read and the send (the keeper moved the alarm) gets nothing sent, on both paths.
- [x] The timer fires once at 45 s and never after cancel; a hung connect rejects with the message; a wallet's answer
      or refusal passes through: `app-connect-timeout.test.ts`.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`. No program change.

## Risks and open questions

- The Solana timeout remounts everything under `SolanaProvider`. It only fires while no Solana wallet is connected,
  which on `/app` is step 1 and on `/dashboard` the connect card, so no page state is lost in practice.
- A wallet that answers after the timeout connects an adapter the page has already dropped; the trader connects again.
- The stale check leaves a window: the keeper can still move the alarm between the re-read and the transaction landing
  (send and confirm latency, about a second). A program-side guard (a `set_caps` instruction that touches only the
  caps, or an expected-alarm argument on `update_params`) would close it fully; that is a follow-up program change.
- `update_params` always resets `last_alarm_update_ts`, even with the alarm unchanged, so each caps raise locks the
  keeper's own alarm moves out for 30 s.
- 45 s can end a connect while the trader is still typing a password or approving. The message says "If you approved
  just now, press Try again."; a wallet that already approved connects at once on the retry.
- Reserves created before F-41 have per-hour = deposit (no fee room), so the dashboard offers them a raise; the card
  says the hourly cap leaves no room for the fee. A stolen keeper key can now take the fee room (at most 0.5 USDC at
  the default fee cap, 5% under 10 USDC) on top of one rescue an hour.
