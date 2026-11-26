# F-17: Recipient preflight

**Task:** B-28 / B-31 follow-up (found in the first live devnet sandbox run, Nov 27) · **Depends on:** F-16 · **PR:** <#, filled at ship>

## What it is

Before a reserve is created, and before the keeper starts watching a testnet position, Talos asks the Hyperliquid
mainnet info endpoint whether the reserve's HyperCore address exists (`{type: "userRole", user}`). For a testnet
target an address with role `missing` is refused, because Circle's forwarder silently drops testnet credits to it.
For mainnet the check never refuses: it only notes that a brand-new account pays HyperCore's 1 USDC activation fee.

## Why the system needs it

The first live devnet sandbox rescue (Solana devnet sig
`WmZbHAQhojSbyU3ueE1qfvkx6teSvujqHoU4Kc1dPEiYjV3CNBk8xkMMK2wDEkZWB9FN3taUQnKFZCDja73k9qm`) burned 10 devnet USDC.
Iris reports `complete` and `forwardState: COMPLETE` (forward tx
`0x65b9002f533b45140a48459e6760753c58a64486bc5700b6b5b5a28fd10715a0`), yet nothing reached the testnet perps balance.
Circle ([CCTP on HyperCore, "Testnet recipient address limitations"](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)):
"The recipient address must already exist on HyperCore mainnet." "Addresses that already exist on mainnet can only
receive up to $1000 testnet USDC." "Transfers to addresses without mainnet state fail silently." The address used,
`0x4ea8a1cf2aE79C6bd4D23918c20eeEb4b4d8468F`, is `missing` on both mainnet and testnet. Without this guard a judge
or trader sets up a sandbox that burns USDC and never credits, with no error anywhere. Users: owner (CLI), keeper
operator, judge running the sandbox.

## Scope

**In:**

- SDK `checkRecipient(hlUser, { testnet, fetch? })` in a new `sdk/src/recipient.ts`, exported from `sdk/src/index.ts`.
- Owner CLI `init`: runs the check (in dry run too, it only reads) before building the instruction; refuses a
  testnet reserve whose address is missing on mainnet, or a failed check, unless `--force-recipient`.
- Keeper startup: when `testnetHl` is true, each position is checked; a failing one gets an `error` event and is not
  watched. If no position is left the keeper exits with that error.
- Keeper credit wait: on testnet the "no HyperCore credit" error adds the hint that the address may lack mainnet state.
- Docs: `docs/sandbox.md` section, one line each in `docs/owner-cli.md`, `docs/keeper.md`, `docs/sdk.md`.

**Out (and where it goes instead):**

- Refusing other roles (`agent`, `vault`, `subAccount`) as a recipient: a separate question (does a credit to an
  agent address strand funds?), follow-up task if the app flow (B-31) needs it.
- Tracking the $1000 testnet cap per address: only noted in the message and docs; sandbox rescues are far below it.
- A program-side check: the program can't read HyperCore state; the owner CLI and app (B-31) are the gates.
- Marketing row: none (a lesson, not a pitch claim).

## Design

`sdk/src/recipient.ts` (~30 lines):

```ts
export const HL_MAINNET_INFO = "https://api.hyperliquid.xyz/info"; // always mainnet: Circle checks mainnet state
export interface RecipientCheck {
  ok: boolean;
  role: string;
  note: string;
}
export async function checkRecipient(hlUser, { testnet, fetch = globalThis.fetch }): Promise<RecipientCheck>;
```

- POST `{type: "userRole", user: hlUser}` to the mainnet endpoint; response `{role: "missing" | "user" | ...}`
  ([info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)).
- testnet + `missing` → `ok: false`, note cites Circle's rule. testnet + any other role → `ok: true`, note: testnet
  credits capped at $1000 per address. mainnet + `missing` → `ok: true`, note: 1 USDC activation fee on the first
  outbound action. mainnet + other → `ok: true`, empty note.
- Non-2xx, network error or a body without a string `role` → throws (never a silent ok). Circle doc linked in a comment.

CLI (`scripts/src/reserve.ts`): `init` gains boolean flag `force-recipient`. Testnet is detected the way the CLI
already selects devnet: the mint (`USDC_MINT` override) is not `USDC_MINT_MAINNET`; no new `--testnet` flag. `Deps`
gains `fetch`. `run` for `init` calls `checkRecipient` first: `ok: false` or a throw → `UsageError`-style refusal
naming `--force-recipient`; with the flag it logs the warning and continues. The note is logged either way.

Keeper: `keeper/src/hl.ts` gains `receivable(positions, { testnet, fetch, emit })` returning the positions that pass
(all of them when `testnet` is false, with no request). `main.ts` filters `cfg.positions` through it before building
watchers. `RescuerDeps` gains `testnetHl?: boolean`; `rescue.ts` appends the hint to the credit-timeout error.

Files: `sdk/src/{recipient.ts,index.ts}`, `scripts/src/reserve.ts`, `keeper/src/{hl.ts,main.ts,rescue.ts}`,
`tests/unit/{recipient.test.ts,owner-cli.test.ts,keeper-rescue.test.ts}`, `docs/{sandbox,owner-cli,keeper,sdk}.md`,
`docs/README.md` (PRD link), this PRD.

## Done when

- [ ] `tests/unit/recipient.test.ts`: `missing` on testnet → `ok: false`; known role on testnet → ok with the $1000
      note; `missing` on mainnet → ok with the activation-fee note; the request goes to the mainnet URL with the
      `userRole` body even for testnet.
- [ ] `tests/unit/recipient.test.ts`: fetch rejecting, a 500, and a body without `role` all throw.
- [ ] `tests/unit/owner-cli.test.ts`: devnet-mint `init` with a missing address is refused before any sign; the same
      with `--force-recipient` produces the plan; mainnet-mint `init` with a missing address passes and logs the note.
- [ ] `tests/unit/owner-cli.test.ts`: a failing fetch on `init` is refused unless `--force-recipient`; non-init
      commands never call fetch.
- [ ] `tests/unit/recipient.test.ts`: keeper `receivable` drops a missing position with an `error` event naming its
      reserve, keeps a valid one, and makes no request when `testnet` is false.
- [ ] `tests/unit/keeper-rescue.test.ts`: a testnet credit timeout's error contains the mainnet-state hint; mainnet's
      does not.
- [ ] `tests/unit/docs.test.ts` passes (PRD linked from `docs/README.md`); `docs/sandbox.md` has the section with the
      quote, the cap and the incident sig + forward tx.

No test touches the network: fetch is injected everywhere.

## Checks that gate the PR

`npm run lint`, `npm run typecheck`, `npm run test:unit`. `test:program` and `lint:rust` must still pass but nothing
here changes the program (no rebuild needed). Feature-specific (optional, read-only, one call each): `userRole` for
the incident address on mainnet returns `missing`.

## Risks and open questions

- **Endpoint shape**: `userRole` is documented but loosely typed; anything without a string `role` throws, so a
  change fails loudly rather than passing.
- **Startup depends on api.hyperliquid.xyz** for testnet keepers: an outage stops the sandbox keeper from starting.
  Accepted: watching an address that can't receive is worse than not starting.
- **Testnet detection by mint** means a custom non-mainnet mint counts as testnet, which is the safe side.
- Rate limits: one request per `init` and one per position at keeper start.
