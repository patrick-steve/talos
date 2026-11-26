# F-14: Security model and final README

**Task:** F-14 (B-06 doc, B-44) in `tasks/01-implementation.md` · **Depends on:** F-00 to F-13 (merged) · **PR:** <#, filled at ship>

## What it is

The three documents a judge or wallet integrator reads first: `docs/security-model.md` (who can do what with the
trader's money, and the honest limits), the final `README.md` (what Talos is, how it works, what is verified with the
command and the current result for each claim, what is not verified yet, and what existed before this repo), and
`docs/README.md` (an index of every doc and PRD). Docs only, plus a small docs test so links and the index can't rot.

## Why the system needs it

Every guard is built and tested, but the claims are scattered over 13 PRDs and 11 topic docs, and the README still
says "work in progress". A judge can't tell what is proved, by which command, and what is still a plan. The security
story ("the keeper can push the button but can't take the car") is the pitch's core and must point at code and tests.
Users: judges, wallet integrators, the trader deciding whether to trust the keeper.

## Scope

**In:**

- `docs/security-model.md`, ported from `margin-reserve/docs/security-model.md` (Soterp -> Talos, `margin_reserve`
  -> `talos`, prototype test files -> `tests/program/*.test.ts`), updated to what is built:
  - Actors table: owner, keeper, stranger, Circle, Pyth, HL agent key: what each can and can't do, each row naming
    the instruction or guard (`programs/talos/src/lib.rs`, `cctp.rs`, `pyth.rs`, `state.rs`) and the test proving it.
  - Fixed destination (hook, `mintRecipient`, `destinationCaller` built on-chain), fresh-price rule (verified Pyth,
    right feed, age, tolerance), caps, hourly window, cooldown, `maxFee` ceiling (`MAX_FEE_CAP` = 2 USDC), pause
    semantics (withdraw always works), keeper worst case, agent key (trade and add margin, no withdraw), sandbox
    (feature implies devnet; mainnet build: `SandboxOnly`, mock account refused), sweep (user-signed).
  - Limits: unaudited; deployer holds the upgrade authority during the hackathon; no documented refund path if a
    Circle forward fails; the fast allowance can run out (falls back to standard, ~28 s); keeper down = no rescue;
    Pyth vs HL mark gap; HL availability depends on the user's jurisdiction.
- `README.md` final: one-liner, how-it-works diagram, "What's verified" table (claim -> command -> current result),
  guard list (short, links to the security model), program ID `G1mvfq7VmbYgbNZnceTptk5VJSpFJa3Pj9NQQx8r1JPY` marked
  not deployed, "For wallets" snippet unchanged, layout table, build and test, "Not yet verified live" (mainnet rescue,
  `agent-check` on testnet, live sweep, devnet sandbox deploy), "Prior work", unaudited note, license.
- `docs/README.md`: one line per doc in `docs/` and per PRD in `docs/prd/`.
- `tests/unit/docs.test.ts` (~40 lines): the drift checks below. No program or TS source changes.
- Marketing hand-off row in `../tasks/marketing/07-from-the-build.md`; stale rows reported, not rewritten.

**Out (and where it goes instead):**

- Running or recording any live transaction (B-04, B-05, B-15: user-run). The README lists them as not verified.
- An audit, freezing the upgrade authority or a multisig: post-hackathon; stated as a limit.
- Pitch copy, demo script: `tasks/02-marketing.md`, not this repo.
- Fixing code the docs reveal is wrong: only code-free fixes (typos, stale doc lines) here; anything else is a
  follow-up issue named in the PR.

## Design

Numbers are measured in this PR, not copied. Each "What's verified" row is filled from a run of its command:

| Claim                                                    | Command                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| CCTP burn is byte-for-byte what real transfers use       | `npm run verify:cctp` (read-only mainnet)                                 |
| Sweep relay matches real HyperCore -> Solana receives    | `npm run verify:receive` (read-only mainnet)                              |
| Guards hold, rescue runs through Circle's real CCTP      | `anchor build --arch v0 && npm run build:sandbox && npm run test:program` |
| Keeper, alarm, encoding, CLI logic                       | `npm run test:unit`                                                       |
| README snippet runs, sandbox devnet-only                 | `tests/program/sdk.test.ts`, `sandbox*.test.ts` (inside `test:program`)   |
| Alarm early enough on Oct 10, 2025                       | `npx tsx sim/oct10-alarm.ts SOLUSDT` (and BTC, ETH)                       |
| Rescue protects as well as parked margin                 | `npx tsx sim/oct10-lanes.ts`                                              |
| A program PDA can open a Jupiter Perps request (roadmap) | `npm run cpi-proof`                                                       |

Prior work (accurate dates): research (latency measurements, 477-liquidation replay, crash sims, protocol checks)
predates the build and lives outside this repo; `sim/jupiter-cpi/` is from a Nov 25, 2026 test; a working prototype
was written on Nov 26, 2026 in a separate local repo, and this repo re-implements it feature by feature through
reviewed PRs #1 to #14 starting Nov 26, 2026. Nothing is claimed for Nov 27 to 29.

`tests/unit/docs.test.ts` reads files only (no network):

- every `docs/*.md` and `docs/prd/F-*.md` is linked from `docs/README.md`, and every link there resolves;
- every relative link in `README.md` and `docs/security-model.md` resolves to a file in the repo;
- the program ID in `README.md` equals `declare_id!` in `programs/talos/src/lib.rs`;
- every `npm run <x>` named in `README.md` exists in `package.json` scripts;
- no "Soterp", "margin_reserve" or "Margin Reserve" in `README.md` or `docs/`.

Files after this PR: `docs/security-model.md`, `docs/README.md`, `tests/unit/docs.test.ts`, edited `README.md`, this PRD.

## Done when

- [ ] `docs/README.md` lists every doc and PRD and all its links resolve: `tests/unit/docs.test.ts`.
- [ ] Every relative link in `README.md` and `docs/security-model.md` resolves: `tests/unit/docs.test.ts`.
- [ ] README program ID matches `declare_id!` and every `npm run` it names exists: `tests/unit/docs.test.ts`.
- [ ] No prototype names left in `README.md` or `docs/`: `tests/unit/docs.test.ts`.
- [ ] README "For wallets" block still runs verbatim: `tests/program/sdk.test.ts` drift test passes.
- [ ] Each security-model guard row names a test in `tests/program/` that exists and passes (`npm run test:program`);
      checked by hand in review, file names by `tests/unit/docs.test.ts` link check.
- [ ] Every number in "What's verified" equals the output of its command in this PR's run, pasted in the PR body.

## Checks that gate the PR

`lint` (Prettier on the markdown), `typecheck`, `test:unit` (new docs suite), `test:program` (after
`anchor build --arch v0 && npm run build:sandbox`, no program change), `lint:rust` (unchanged). Feature-specific:
`npm run verify:cctp`, `npm run verify:receive`, `npm run cpi-proof`, `sim/oct10-alarm.ts` x3 and `sim/oct10-lanes.ts`,
outputs pasted in the PR. Read-only only; never send a transaction.

## Risks and open questions

- Verifiers scan recent mainnet transfers, so their sample can change between runs: quote the run date with the count.
- The sims need the Binance klines download (`sim/data/`, ignored); if unavailable, quote the committed
  `sim/out/oct10-lanes.json` and the alarm numbers from `docs/alarm.md`, and say so.
- "Agent key can't withdraw" rests on Hyperliquid's documented agent rules; `agent-check` has not run (no testnet
  key), so the doc says documented, not verified.
- Overclaiming is the main risk: anything without a command and a result goes under "Not yet verified live".
