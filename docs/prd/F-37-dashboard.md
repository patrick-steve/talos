# F-37: Trader dashboard

**Task:** F-37 · **Depends on:** F-06, F-32, F-33, F-34, F-36 · **PR:** <#, filled at ship>

## What it is

`/dashboard`: the trader's protected positions. One card per reserve the connected Solana wallet owns, with the
backup and its limits from the chain, the position and every rescue step live from the keeper, the owner's withdraw
and pause, and a "Bring USDC back to Solana" card where the trader's own EVM wallet signs the sweep.

## Why the system needs it

After `/app` the trader had nowhere to see their protection: whether the keeper is watching, how close the position
is, what a rescue did, or how to get the money out. The owner actions (F-32) and the filtered stream and `/health`
(F-34) had no page using them.

## Scope

**In:**

- Not connected: the Solana connect prompt. No reserves: "No protected positions yet" and a link to `/app`.
- Per reserve: coin and side, backup (vault USDC), the on-chain alarm (`alarmPriceE8 / 1e8`), caps per rescue and per
  hour (plus hourly left from the keeper's `backup`), trims on/off, paused badge, the Hyperliquid address (explorer
  link), the reserve on Solscan (`?cluster=devnet` on devnet).
- Live: one `EventSource` on `/events?reserve=…` (at most 20, one connection for all cards). From `tick`: mark,
  liquidation, distance, the keeper's alarm price. `/health?reserve=…` every 10 s for the online badge.
- Rescue log per reserve: alarm, rescue sent, Solana confirmed (Solscan), Circle CCTP (Iris, looked up by the same
  signature, which is also the burn), credited, margin added, trimmed, and refused / empty / skipped / failed in plain
  words, with the time and the seconds since the alarm.
- Owner: Withdraw (amount, "Withdraw all", works while paused, said on the page), Pause / Resume, "Add backup" (`/app`).
- Sweep: connect the EVM wallet, show `clearinghouseState.withdrawable`, sign `sendToEvmWithData` to Solana.
- Routes: Vite entry `app/dashboard.html`, Caddy `/dashboard` and `/dashboard/*`, Vercel rewrites; the nav gains
  "Dashboard"; `/app`'s done screen goes to `/dashboard`.

**Out (and where it goes instead):**

- Top-up stays `/app`'s protect (the card links there). Refill into the vault (`--to reserve`) stays the CLI.
- Our own relay of the sweep's receive (`npm run sweep -- --relay`) stays the CLI; the page relies on Circle's relayer.

## Design

- `app/src/dashboard/model.ts` (pure): `reduceLive` folds the stream into `{ tick, backup, closed, unwatched, alarmT,
log }` per reserve and ignores other reserves. Log lines reuse the terminal's `LogItem`, its repeat folding
  (`appendLog`, extracted from `sandbox/state.ts`) and its backup parser (`parseBackup`); the wording is the
  dashboard's own, because the terminal's is sandbox-specific (devnet links, simulated cuts, no `margin_added`).
  Seconds since the alarm come from the event's own `secondsSinceAlarm`, else from the latest `alarm`. Every
  (re)connect starts the state empty, since the keeper replays each reserve's history.
- `onlineState`, from `/health` as `keeper/src/health.ts` builds it: unreachable or malformed → offline; reserve absent
  → "waiting for the keeper" (discovery every 30 s), or "not watched" with the keeper's `unwatched` reason;
  `lastTickAgeSecs` null → waiting (first read); 10 s or more → offline; under 10 s → online, then what it sees: a
  `tick` under 10 s old (keeper clock, `health.now`) shows the numbers; else, in live mode with `warm` false, the
  volatility estimate is warming (60 reads); else no open position (or none with a liquidation price). `lastTickMs`
  advances on every good read, position or not, but `tick` is emitted only for an evaluated position. A position the
  keeper runs in dry run gets its own grey badge ("it watches but will not send"). A `/health` answer older than 20 s
  on the local clock reads as offline (each poll times out after 8 s, and a poll in flight is not stacked). The stats
  show a tick only while it is fresh (`freshTick`: under 10 s on the keeper clock, advanced by local time since the
  answer), else "–". A reserve past the first 20 reads "No live data".
- Stream: `app/src/sandbox/stream.ts`, shared with `/sandbox`. When the browser gives up (`readyState` CLOSED) it
  opens a new EventSource after 2 s, doubling to 30 s, reset on open; the page says "Live stream reconnecting" meanwhile.
- `parseUpTo`: `^\d+(\.\d{1,6})?$`, above 0, at most the vault (or withdrawable) rounded down, compared in
  6-decimal units; its `text` is the canonical amount, which is what the sweep signs. "All" rounds down. A sweep needs
  at least 1 USDC (Circle keeps about 0.5). Log links only for a base58 signature, URL-encoded.
- The sweep is refused unless Solana mainnet pairs with Hyperliquid mainnet or devnet with testnet (`sweepBlocked`):
  a mixed pairing would burn to a cluster this keeper's Solana cannot redeem.
- The log component moved to `app/src/sandbox/Log.tsx` (shared by `/sandbox` and `/dashboard`), the nav pill to
  `app/src/onboard/Nav.tsx` (shared by `/app` and `/dashboard`).
- Sweep: `sdk/src/sweep-action.ts` holds `sweepActionParams`, `solanaAtaHook` and `SWEEP_HOOK_LEN` without
  `node:crypto` (which `sweep.ts` needs for `RECEIVE_MESSAGE_DISC`); `sweep.ts` re-exports them, so scripts, keeper
  and tests are unchanged. `app/src/hl/sweep.ts` calls `ExchangeClient.sendToEvmWithData` with the trader's viem
  wallet and no `signatureChainId` (the wallet's chain, as F-33's `approveTalos`). Library: `@nktkas/hyperliquid`
  0.33.3, `esm/api/exchange/client.js` line 1203 `sendToEvmWithData(params, opts)`, implemented in
  `_methods/sendToEvmWithData.js` (user-signed EIP-712 `HyperliquidTransaction:SendToEvmWithData`, `isTestnet`
  picks the chain). Destination: the owner's wallet ATA for the cluster's USDC (`mintFor(config)`), domain 5, with the
  createATA hook.

## Plan

1. `sdk/src/sweep-action.ts`, `sdk/src/sweep.ts`: split the browser-safe builder out, re-export it.
2. `app/src/sandbox/state.ts`, `Log.tsx`, `Terminal.tsx`: export `parseBackup` and `appendLog`; move the log list.
3. `app/src/onboard/Nav.tsx`, `Onboard.tsx`, `solana-port.ts`, `app/src/solana/index.ts`: shared nav, done button,
   port exports (`useReserves`, `useOwnerActions`, `mintFor`).
4. `app/src/dashboard/{model,live}.ts`, `Dashboard.tsx`, `main.tsx`, `dashboard.css`, `app/dashboard.html`,
   `app/src/hl/sweep.ts`.
5. `app/vite.config.ts`, `deploy/Caddyfile.template`, `deploy/vercel.json`, `scripts/build-web.sh` (comment only: it
   already copies every built file but `index.html`), `docs/deploy.md`, `docs/sweep.md`.
6. Tests: `tests/unit/dashboard.test.ts`, `sweep.test.ts` (pin), `deploy.test.ts`.

## Done when

- [x] The stream folds per reserve: ticks, backup, the rescue in order with seconds since the alarm, refusals with a
      repeat count, failures, closed and unwatched (`dashboard.test.ts`).
- [x] The online state covers each `/health` shape, including watched with no open position (`dashboard.test.ts`).
- [x] Amount validation, "all" rounded down and always valid, the 1 USDC sweep minimum, the cluster pairing guard,
      the stream query capped at 20, the reconnect backoff (`dashboard.test.ts`).
- [x] Dry run, a stale `/health` answer and stale ticks each read honestly (`dashboard.test.ts`).
- [x] The browser-safe builder is the one `sweep.ts` exports, its whole output pinned, no `node:` import
      (`sweep.test.ts`).
- [x] `/dashboard` on Caddy and Vercel, built by Vite (`deploy.test.ts`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`.

## Risks and open questions

- The sweep on testnet (HyperCore testnet to Solana devnet) has not been run end to end by us; the page says so. On
  mainnet it is the route `npm run sweep` uses and `verify:receive` checked.
- If Circle's relayer does not complete the receive, the trader needs `npm run sweep -- --relay <HyperEVM tx>`; the
  page does not find the burn for them.
- The vault shown is the chain's; a `backup` event with a new vault triggers a re-read, so it follows rescues.
- Reserves beyond the keeper's 20 per request show chain data only, with a note.
