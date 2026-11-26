# F-18: Live-run log

**Task:** B-04, B-41 (records only) · **Depends on:** F-17 · **PR:** [#20](https://github.com/patrick-steve/talos/pull/20)

## What it is

A plain record, in `docs/rescue-log.md`, of the first three runs on real networks: one hand-built 10 USDC CCTP V2
fast transfer on mainnet from Solana to a HyperCore perps balance, and two devnet judge-sandbox rescues by the keeper.
Each gets UTC times from the logs, explorer links and what did and did not happen. The README "What's verified" table
gains the two rows these runs support. Plus one small code fix: the `test-transfer` dry run no longer fails at random
with `BlockhashNotFound`.

## Why the system needs it

Until now every claim in the README came from verifiers, LiteSVM or replays. These runs are the first live evidence
(8.5 s burn to credit on mainnet), and the first devnet run found the silent-drop case that F-17 guards against. A judge
needs the links to check them, and the pitch needs the numbers with their limits stated. The flake made the dry run,
the step the user runs before the real send, fail twice on Nov 27 on the public RPC for no real fault.

## Scope

**In:**

- `docs/rescue-log.md`: a "Live runs" section with three entries (times are UTC, Nov 26, 2026, from the log lines):
  1. **Mainnet transfer (B-04), 18:31:18.** `npm run test-transfer -- --send`, user-approved and user-signed. 10 USDC
     from `762ypyMwFP4hgcQAYaoegovR3nbg3GZeozpMBdxDnJZE` to HyperCore `0x5d5555C38708D83d873283Dd329b6B1587C021CA`.
     Solana tx `21euaoad…weD6p` (Solscan link), confirmed in 0.6 s. `maxFee` 0.303959 (simulated), Circle fee taken
     0.298523 (Iris `feeExecuted`), 9.701477 USDC credited 8.464 s after the burn's block time (ledger hash
     `0x4b4d8e76…483e`, row type `send`). Stated as a hand-built transfer, not a keeper rescue, and n = 1.
  2. **Devnet sandbox run 1, 17:18:33, local keeper.** Reserve `DW2aA3P1…7iKsm`, HL `0x4ea8a1cf…468F`. alarm to
     `rescue_sent` 1.776 s, to `solana_confirmed` 3.601 s, sig `WmZbHAQh…3k9qm` (Solana Explorer, devnet). Iris
     `complete`, forward tx `0x65b9002f…15a0`. Not credited on the Hyperliquid testnet: the address had no mainnet
     state, which Circle documents as a silent failure. Links to F-17 as the fix.
  3. **Devnet sandbox run 2, 18:34:01, keeper on the cloud server, crash pressed on the public URL.** Reserve
     `bhLySLt7…ohaK`, HL `0x5d55…21CA` (by then with mainnet state). alarm to `rescue_sent` 0.504 s, to
     `solana_confirmed` 1.076 s, sig `3yRh6z5Q…FyGW6Kye1BqaT`. Iris `complete`; forward tx `0xb4b77bdf…a342` on HyperEVM
     testnet: status 1, 9.701729 USDC minted, moved to CoreDepositWallet `0x0b80659a…c206`, which emitted a deposit for
     `0x5d55…` of 970172900 (8-decimal units). **Open:** the Hyperliquid testnet had not credited it at the time of
     writing; a possible cause (testnet's view of mainnet state lags) is unconfirmed.
- `docs/rescue-log.md` intro and `docs/README.md` index line: no longer "empty until the first live rescue"; say no
  keeper rescue has run on mainnet yet. B-41's three mainnet scenarios stay open and are listed as such.
- `README.md`: "What's verified" gains two rows (mainnet transfer: credited, n = 1, 8.5 s; devnet sandbox: keeper
  rescue live on devnet, final testnet credit open). "Not yet verified live" drops "The judge sandbox deployed on
  devnet" and keeps the mainnet keeper rescue, agent key and live sweep. The "Not deployed yet" line under Program and
  `docs/sandbox.md` ("not done here (B-15)") are corrected to say the sandbox build runs on devnet, with the program
  id read from run 2's devnet transaction (read-only RPC).
- `scripts/src/simulate.ts`: `simulateSigned(conn, tx)` turns the signed legacy `Transaction` into a
  `VersionedTransaction` and calls `simulateTransaction(vtx, { replaceRecentBlockhash: true, sigVerify: false })`.
  The two must go together (the RPC rejects `replaceRecentBlockhash` with `sigVerify`). The legacy overload of
  web3.js 1.x takes no config, hence the conversion. `test-transfer.ts` uses it; the signed tx it later sends is
  unchanged.
- `tests/unit/simulate.test.ts` for the helper (the connection is passed in, so a fake one is enough).

**Out (and where it goes instead):**

- B-41's three recorded mainnet keeper scenarios (normal rescue, refused at cap, empty reserve then shrink): need a
  mainnet deploy and funds; stay on the task list.
- Chasing the run-2 testnet credit: recorded as open; if it lands later, a one-line docs update.
- Committing the raw JSON lines: `docs/rescue-log.jsonl` stays ignored; the doc quotes the fields it uses.
- Other scripts: `scripts/src` has no other `simulateTransaction` call (`reserve.ts` and `sweep.ts` only send or read;
  checked with grep), so nothing else changes.

## Design

Files after this PR: `docs/rescue-log.md` (new section), `docs/README.md`, `docs/sandbox.md`, `README.md`,
`scripts/src/simulate.ts` (new, ~15 lines), `scripts/src/test-transfer.ts` (one call changed), `tests/unit/simulate.test.ts`
(new). Sources: the two keeper JSON lines and the `watch-credit` line (local scratch log, no secrets), Circle
[CCTP on HyperCore, testnet recipient limits](https://developers.circle.com/cctp/concepts/cctp-on-hypercore), Solana RPC
[`simulateTransaction`](https://solana.com/docs/rpc/http/simulatetransaction) (`replaceRecentBlockhash` conflicts with
`sigVerify`). Numbers are copied, never rounded beyond what the log holds; times are UTC. No transaction is sent.

## Done when

- [ ] `simulateSigned` calls `simulateTransaction` once with a `VersionedTransaction` whose message and signatures
      equal the signed tx's, and with `{ replaceRecentBlockhash: true, sigVerify: false }`; the result is passed
      through (`tests/unit/simulate.test.ts`).
- [ ] `test-transfer.ts` has no direct `simulateTransaction` call left (`tests/unit/simulate.test.ts`, reads the file).
- [ ] Every relative link in `README.md` and `docs/` still resolves, and every `npm run` the README names exists
      (`tests/unit/docs.test.ts`, unchanged).
- [ ] `docs/rescue-log.md` holds all three signatures, both forward tx hashes and the ledger hash, each in a link
      (`tests/unit/docs.test.ts`, one new assertion).
- [ ] The dry run passes on the public mainnet RPC: `npm run test-transfer` (no `--send`) prints `simulation: ok`
      (manual, output in the PR).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `lint:rust`. `test:program` is run once to show no regression (no program change).
Feature-specific: the dry run above, read-only, and a read-only devnet RPC lookup of run 2's program id.

## Risks and open questions

- Overstating: n = 1 on mainnet, and run 2's testnet credit is open. The doc says both in the first line of each entry.
- `replaceRecentBlockhash` means the simulation no longer proves the fetched blockhash is valid; the send path still
  confirms and fails loudly if it expired, so this only removes a false negative.
- Dates: the brief says Nov 26-27; the log timestamps are all Nov 26 UTC (the flake was seen on Nov 27). The doc uses
  the log times.

## Plan

Steps 1-2 (code) and 3-6 (docs) are independent; step 7 needs both. No program change, no transaction sent.

1. **`scripts/src/simulate.ts`** (new, ~15 lines): `simulateSigned(conn, tx)`, typed against
   `Pick<Connection, "simulateTransaction">` so a fake can be passed. Builds
   `new VersionedTransaction(tx.compileMessage(), tx.signatures.map((s) => s.signature ?? new Uint8Array(64)))` (or
   `VersionedTransaction.deserialize(tx.serialize())`, whichever keeps the test exact) and returns
   `conn.simulateTransaction(vtx, { replaceRecentBlockhash: true, sigVerify: false })`. No top-level side effects, so
   the test can import it.
2. **`scripts/src/test-transfer.ts`** (~2 lines): import `simulateSigned`, replace `conn.simulateTransaction(tx)`. The
   signed `tx`, `--send` guard and `sendRawTransaction` stay as they are (the existing guard test in
   `tests/unit/cctp.test.ts` keeps passing).
3. **Read-only lookup**: `getTransaction` on run 2's devnet sig (`3yRh6z5Q…`) via the public devnet RPC to read the
   sandbox program id (the program invoked with the `rescue` instruction). Also re-read the scratch `local-rescue-log.jsonl`
   and `server-state.txt` for the exact numbers and times; quote only fields, no file copy.
4. **`docs/rescue-log.md`** (~45 lines added): new intro sentence (no keeper rescue on mainnet yet; B-41 scenarios
   open) and a "Live runs" section with the three entries exactly as in Scope (times UTC, Nov 26), each with full
   signatures/hashes as links: Solscan (mainnet tx), Solana Explorer `?cluster=devnet` (two devnet sigs), the testnet
   HyperEVM explorer (two forward txs), and the Hyperliquid explorer for the ledger hash. First line of each entry says
   its limit (n = 1 hand-built transfer / not credited / credit open).
5. **`README.md`** (~8 lines): two new "What's verified" rows (mainnet transfer: 9.701477 USDC credited 8.5 s after
   burn, n = 1, not a keeper rescue; devnet sandbox: keeper rescue live on devnet in 1.076 s to Solana confirm,
   final testnet credit open), both pointing to `docs/rescue-log.md`; adjust the "Every result below is from a run on
   2026-11-26" note so it covers the live rows; drop "The judge sandbox deployed on devnet" from "Not yet verified
   live" and reword the first bullet (rescue-log no longer empty); fix "**Not deployed yet**" under Program (mainnet
   program not deployed; sandbox build on devnet at `<id from step 3>`); bump the `test:unit` count after step 7.
6. **`docs/sandbox.md`** (~2 lines) and **`docs/README.md`** (1 line): sandbox runs on devnet (program id, link to the
   rescue log) instead of "not done here (B-15)" / "once ... deployed"; index line drops "empty until the first live
   rescue".
7. **Tests** (`tests/unit/simulate.test.ts` new, ~40 lines; `tests/unit/docs.test.ts` +~10 lines), then checks:
   `npm run lint`, `typecheck`, `test:unit`, `lint:rust`, one `test:program` regression run, and the manual dry run
   `npm run test-transfer` (no `--send`, only if `.env` is present; output pasted in the PR). Then the marketing
   hand-off line in `../tasks/marketing/07-from-the-build.md` (8.5 s mainnet credit, 1.076 s devnet rescue to Solana
   confirm) with the PR number at ship.

### Test cases

| Done-when item                                              | Test                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simulateSigned` calls once with the right tx and config    | `simulate.test.ts`: sign a 1-ix tx with two local keypairs and a dummy blockhash; fake conn records calls; assert one call, `vtx.message.serialize()` equals `tx.serializeMessage()`, signatures equal, config deep-equals `{ replaceRecentBlockhash: true, sigVerify: false }`, return value is the fake's object (same reference) |
| `test-transfer.ts` has no direct `simulateTransaction` call | `simulate.test.ts`: read the file; no `simulateTransaction(` match, one `simulateSigned(tx)` match                                                                                                                                                                                                                                  |
| Links resolve, `npm run` names exist                        | existing `docs.test.ts` tests (unchanged), extended to `docs/rescue-log.md` and `docs/sandbox.md` only if they are not already covered by the index check                                                                                                                                                                           |
| All sigs and hashes in `rescue-log.md`, each in a link      | `docs.test.ts` new test: for the 3 Solana sigs, 2 forward tx hashes and the ledger hash, assert `rescue-log.md` matches `](https://...<value>...)`                                                                                                                                                                                  |
| Dry run prints `simulation: ok`                             | manual, read-only, never `--send`                                                                                                                                                                                                                                                                                                   |

Guards: the existing `test-transfer only broadcasts behind an explicit --send` test must stay green unchanged, and the
prototype-name test covers the edited docs.
