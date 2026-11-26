# F-12: Keeper sandbox: crash, reset and price endpoints

**Task:** F-12 (B-28, keeper side) in `tasks/01-implementation.md` · **Depends on:** F-08, F-09, F-11 · **PR:** [#13](https://github.com/patrick-steve/talos/pull/13)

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

## Plan

Ordering:

- Steps 1 to 4 are independent.
- Step 5 needs 1 and 2.
- Step 6 needs 1 to 5.
- Steps 7 and 8 follow step 6.
- Step 9 (docs) can run any time.

Line counts are rough net additions.

1. **`keeper/src/config.ts`** (+30): add the sandbox fields and their validation.
   - Add `SandboxConfig { side: Side; liqPx; startPrice; size? }` and put `sandbox?: SandboxConfig` on `WatchConfig`.
   - Add `cluster: "mainnet" | "devnet"` to `KeeperConfig`. It defaults to `mainnet`, and any other value fails.
   - A `sandbox(i, v)` validator requires:
     - `side` is `long` or `short`.
     - `liqPx` and `startPrice` are finite and greater than 0.
     - `startPrice` is on the safe side of `liqPx` (long: above it, short: below it).
     - `size`, when given, is finite and greater than 0.
   - After the positions are parsed, any sandbox position fails if `cluster !== "devnet"` or `!testnetHl`, with
     `config: sandbox positions need cluster "devnet" and testnetHl true`.
2. **`keeper/src/events.ts`** (+1/-1): add `"sandbox_price"` to `EventType` and drop the "F-12 extends" comment.
3. **`keeper/src/watch.ts`** (+3): add `sandbox?: boolean` to `WatcherDeps`.
   - Sigma becomes `sandbox ? 0 : this.vol.sigma`.
   - The warm-up gate becomes `!dryRun && !sandbox && !this.vol.warm`.
4. **`keeper/src/rescue.ts`** (+5): add `sandbox?: boolean` to `RescuerDeps`.
   - After `hl_credited`, a sandbox rescue sets `line.margin = "none"` and stamps
     `margin_added { sandbox: true, usdc, note: "simulated position; the credit is real on Hyperliquid testnet" }`
     before the cross and isolated branches.
   - It never calls the agent. Shrink is never reached in sandbox mode because main passes no agent.
5. **`keeper/src/sandbox.ts`** (new, about 95 lines). Exports:
   - `class Sandbox(c: WatchConfig, deps: { reserve: PublicKey; signer: PublicKey; send: (ix) => Promise<string>; emit; dryRun })`.
     - `price` starts at `startPrice`.
     - `read(): Promise<Snapshot>` returns a cross position with the configured `liqPx`, `entryPx = startPrice` and
       `size ?? 1`. The mark is the current price.
     - `setPrice(p)` throws unless `Number.isFinite(p) && p > 0`. Outside dry run it calls
       `send(sandboxSetPriceIx({ signer, reserve, priceE8: BigInt(Math.round(p * 1e8)) }))`. It then updates the price,
       emits `sandbox_price` and returns `{ reserve, price }`.
     - `crash()` moves the price to `liqPx * (1 +/- floorFor(coin) / 2)` on the danger side, rounded with `toFixed(4)`.
     - `reset()` sets the price back to `startPrice`.
     - Signing lives in main's `send` closure, so `sandbox.ts` never holds a keypair.
   - `mockPriceSource(getData: () => Promise<Buffer | null>, reserve: PublicKey): PriceSource`.
     - It checks the length is 56, the discriminator is `DISC.mockPriceAccount`, and the reserve bytes at 8..40 match.
     - It returns `{ data: [], priceE8: u64 at 40, publishTime: Number(i64 at 48) }`.
   - `sandboxRoutes(sandboxes: Sandbox[]): Record<string, Route>` serves `/crash`, `/reset` and `/price`.
     - An optional body `reserve` picks the sandbox. Without one, the first sandbox is used.
     - `/price` requires `typeof body.price === "number"`.
     - Any throw becomes a 400 through the F-08 server.
   - `DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"` and
     `assertDevnet(conn: Pick<Connection, "getGenesisHash">)`.
6. **`keeper/src/main.ts`** (+35): wire it all in.
   - At start, if any position has `sandbox`, run `await assertDevnet(conn)`. This is a read-only call and runs before
     `startEvents`.
   - When `cluster` is devnet, the default RPC is `https://api.devnet.solana.com`.
   - For each sandbox position, build a `Sandbox` whose `send` signs and confirms a one-instruction transaction with
     `keeper`. In dry run, `send` is never called and no key is loaded.
   - Pass `sandbox: true, read: () => sb.read()` to the Watcher.
   - Pass `sandbox: true`, a `price` from `mockPriceSource(...)` and no agent to the Rescuer.
   - The sandbox chain's `sendRescue` sends `rescueIx({ ..., priceUpdate: mockPricePda(reserve) })` with a compute
     budget and no Pyth post, and returns `{ sig, pythTxs: [] }`.
   - Pass `sandboxRoutes(sandboxes)` to `startEvents`, and log the route URLs when there are any.
7. **`keeper/config.sandbox.example.json`** (new, about 15 lines): the prototype's file plus `"cluster": "devnet"`, with
   the devnet RPC.
8. **`tests/unit/keeper-sandbox.test.ts`** (new, about 180 lines). It uses fakes only: a recording `send`, an array of
   emitted events, a fake `getGenesisHash`, and `startEvents(0, tmpLog, sandboxRoutes(...))` for HTTP. One case per
   Done-when item, plus guards:
   1. **crash (long and short):**
      - The price equals `round4(liqPx * (1 +/- floor/2))` and lies past `decide(...).alarm` at sigma 0, on the
        danger side.
      - A fresh `Watcher { sandbox: true, dryRun: false, read: sb.read }` emits `alarm` on its first `tick`, so no
        warm-up runs.
      - `onAlarm` is called once.
   2. **reset:** after `crash`, `reset()` gives price and `read().mark` equal to `startPrice`, and the next tick emits
      `alarm_cleared`.
   3. **routes:**
      - `/price` returns 400 when `price` is missing, `0`, `-1`, `"abc"` or `"75"`. With `{ price: 70 }` it returns
        200 and `{ reserve, price: 70 }`.
      - `/crash` and `/reset` return 200 with the expected prices.
      - An unknown `reserve` returns 400.
      - Responses carry `access-control-allow-origin: *`, and OPTIONS returns 204.
   4. **dry run:**
      - `setPrice`, `crash` and `reset` with `dryRun: true` never call `send`, and still emit `sandbox_price`.
      - Guard: in live mode each press calls `send` exactly once, and the instruction's u64 is
        `round(price * 1e8)`.
   5. **config gate:**
      - `loadConfig` refuses a sandbox position with `cluster` missing or `mainnet`, or with `testnetHl` false.
      - It rejects a bad `side`, `liqPx <= 0`, a danger-side `startPrice`, a bad `size` and a bad `cluster`.
      - `config.sandbox.example.json` loads once its placeholder keys are replaced.
      - `assertDevnet` rejects the mainnet genesis hash `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` and accepts
        devnet's.
   6. **MockPrice decoding and the sandbox note:**
      - `mockPriceSource` decodes a built 56-byte account. It rejects a wrong discriminator, a wrong reserve, a
        missing account and a wrong length.
      - A `Rescuer { sandbox: true }` reaches `margin_added` with `sandbox: true` and the note, and never calls the
        agent.
      - The minimal chain, quote and ledger fakes are local to this file, not imported from keeper-rescue.test.ts.
9. **Docs** (+60):
   - `docs/sandbox.md` gets a "Keeper side" section covering:
     - the config and its devnet gate
     - the genesis check
     - the three endpoints, with `curl` examples
     - the crash formula
     - that the owner's `alarmPriceE8` must sit outside the crash price
     - what is real (the devnet rescue, CCTP and the testnet credit) versus what is simulated (the position)
     - the steps a judge follows
   - `docs/keeper.md` gets:
     - the `cluster` and `sandbox` config fields
     - the `sandbox_price` event
     - the `margin_added` event with `sandbox: true`
     - the routes
10. **DRY_RUN smoke (Done-when 7):**
    - Run `DRY_RUN=1 KEEPER_CONFIG=<tmp sandbox config> npm run keeper` against `https://api.devnet.solana.com`. Its
      only RPC call is the read-only genesis hash, since a dry run never acts on an alarm.
    - Then `curl -X POST` these on loopback: `/crash`, `/price {"price":70}`, `/price {"price":0}` (expect 400) and
      `/reset`. Paste the output into the PR.
    - If devnet RPC is unreachable, say so and rely on case 3.
11. **Gates:**
    - `npm run lint`, `typecheck` and `test:unit` must pass.
    - `test:program` and `lint:rust` are unchanged, because nothing under `programs/` is touched. Confirm with
      `git diff --stat`.

Total: about 170 lines of product code, about 180 lines of tests and about 60 lines of docs.
