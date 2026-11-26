# F-12: Keeper sandbox: crash, reset and price endpoints

**Task:** F-12 (B-28, keeper side) in `tasks/01-implementation.md` · **Depends on:** F-08, F-09, F-11 · **PR:** <#>

## What it is

The keeper half of the judge sandbox. A position in the keeper config can carry `sandbox: { side, liqPx,
startPrice, size? }`. The keeper then watches a simulated position whose mark is a price it controls, and serves
three buttons on the events server: `POST /crash`, `POST /reset` and `POST /price {price}`. Each one sets the
reserve's on-chain `MockPrice` (F-09's `sandbox_set_price`) and the simulated mark together. A crash puts the price
inside the alarm, the next tick alarms, and F-11's executor runs a real devnet `rescue` that reads the `MockPrice`
instead of Pyth. The USDC then crosses Circle CCTP V2 and lands in the trader's Hyperliquid testnet perps balance.

## Why the system needs it

B-28's done-when is "a stranger can trigger a rescue from the live link without funding anything". F-09 gave the
program a mock price. Without this PR nothing sets it, nothing simulates the position, and the app has no button to
press. Users: judges, and the team recording the demo.

## Scope

**In:**

- `keeper/src/config.ts`: `SandboxConfig` on `WatchConfig`, validated (side `long|short`, positive `liqPx` and
  `startPrice` on the safe side of `liqPx`, optional positive `size`), plus a top-level `cluster: "mainnet" | "devnet"`
  (default `mainnet`). Any sandbox position is refused unless `cluster` is `devnet` and `testnetHl` is true.
- `keeper/src/sandbox.ts` (new): `Sandbox` class with `read()` (a simulated cross `Snapshot`, mark = current price),
  `setPrice(price)` (rejects non-finite or <= 0; sends `sandboxSetPriceIx` unless dry run; emits `sandbox_price`),
  `crash()` (`liqPx * (1 + floor/2)` for a long, `(1 - floor/2)` for a short, `floorFor(coin)` from the SDK, rounded
  to 4 decimals) and `reset()` (back to `startPrice`). Also `mockPriceSource(conn, reserve)`: a `PriceSource` that
  decodes the reserve's `MockPrice` account (`disc[8] | reserve[32] | price_e8 u64 | publish_time i64`,
  `programs/talos/src/state.rs`) with `data: []`.
- `keeper/src/watch.ts`: a `sandbox` flag on `WatcherDeps`: sigma 0 and no warm-up gate.
- `keeper/src/rescue.ts`: a `sandbox` flag on `RescuerDeps`: `margin_added` is emitted with `sandbox: true` and
  `note: "simulated position; the credit is real on Hyperliquid testnet"` (no agent call, the position is fake).
- `keeper/src/main.ts`: per sandbox position, wire `Sandbox.read`, `mockPriceSource`, and a `sendRescue` that passes
  `mockPricePda(reserve)` as `priceUpdate` to `rescueIx` with no Pyth post; register the three routes (optional
  `reserve` in the body picks the position, else the first sandbox one). At start, if any position is a sandbox one,
  read the RPC's genesis hash and refuse to run unless it is devnet's (read-only call).
- `keeper/src/events.ts`: add `sandbox_price` to `EventType` (CORS and 400-on-throw already exist from F-08).
- `keeper/config.sandbox.example.json` (port of the prototype's).
- `tests/unit/keeper-sandbox.test.ts`; `docs/sandbox.md` keeper section; `docs/keeper.md` config and events.

**Out (and where it goes instead):**

- Deploying the sandbox program, funding the keeper with devnet SOL and faucet USDC, a live crash run: B-15, needs
  the user.
- The crash button UI and "test mode" labelling in the app: frontend (B-32).
- Public hosting of the keeper's routes (they stay bound to 127.0.0.1): B-02 cloud box.

## Design

Ported from `margin-reserve/keeper/src/main.ts` (`SandboxConfig`, `readPosition`, `setSandboxPrice`, `crash`,
`reset`, the `isSandbox` branches and the `/crash`, `/reset`, `/price` routes), split along F-08/F-11's injected
seams instead of one `Watcher` class. Names match the prototype except `setSandboxPrice` -> `Sandbox.setPrice`.
`priceE8 = BigInt(Math.round(price * 1e8))` as in the prototype. The genesis check uses devnet's genesis hash
`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` (https://solana.com/docs/references/clusters). The config gate is
the testable guard; the genesis check stops a devnet-labelled config that points at a mainnet RPC.

Files after this PR: `keeper/src/sandbox.ts` (new), `keeper/config.sandbox.example.json` (new),
`tests/unit/keeper-sandbox.test.ts` (new); edits to `config.ts`, `watch.ts`, `rescue.ts`, `events.ts`, `main.ts`,
`docs/sandbox.md`, `docs/keeper.md`.

## Done when

- [ ] `crash()` sets the price to `liqPx * (1 +/- floor/2)` rounded to 4 decimals on the danger side (long and
      short), and the next `Watcher.tick` emits `alarm` with no warm-up. `tests/unit/keeper-sandbox.test.ts`
- [ ] `reset()` returns the price and the simulated mark to `startPrice`. `tests/unit/keeper-sandbox.test.ts`
- [ ] `POST /price` with a missing, zero, negative or non-numeric price returns 400; a good one returns 200 with
      `{ reserve, price }`; `POST /crash` and `/reset` work; responses carry CORS. `tests/unit/keeper-sandbox.test.ts`
- [ ] In dry run, `setPrice`, `crash` and `reset` send no transaction (the injected sender is never called).
      `tests/unit/keeper-sandbox.test.ts`
- [ ] `loadConfig` refuses a sandbox position when `cluster` is missing or `mainnet`, or `testnetHl` is false, and
      rejects bad sandbox fields. `tests/unit/keeper-sandbox.test.ts`
- [ ] `mockPriceSource` decodes a 56-byte `MockPrice` (and rejects a wrong discriminator or reserve); a sandbox
      rescue's `margin_added` carries `sandbox: true` and the note. `tests/unit/keeper-sandbox.test.ts`
- [ ] DRY_RUN smoke: the keeper started with `config.sandbox.example.json`-shaped config answers `/crash`, `/reset`
      and `/price` on loopback (run if cheap; output in the PR).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit` (existing keeper suites keep passing), `test:program` and `lint:rust` unchanged
(no program change). Feature-specific: the DRY_RUN route smoke above. No devnet transaction is sent.

## Risks and open questions

- Routes are unauthenticated: anyone who can reach the port can move the mock price. Acceptable because it is
  devnet-only and loopback-bound; public hosting (B-02) must add a proxy or rate limit.
- `crash` only lands inside the alarm if the owner's on-chain `alarmPriceE8` sits outside `liqPx * (1 +/- floor/2)`.
  docs/sandbox.md tells the judge to set the reserve's alarm from the same `liqPx`.
- Each button press costs the keeper a devnet transaction fee; a spammed `/price` can drain devnet SOL. Low impact.
