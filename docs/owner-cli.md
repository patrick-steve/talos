# Owner CLI: `npm run reserve`

The trader's own tool for running a Talos reserve from a terminal until the web app exists: create it, fund it,
pause it, move its alarm, read it, and take the money back. Code: [`scripts/src/reserve.ts`](../scripts/src/reserve.ts).
Tests: [`tests/unit/owner-cli.test.ts`](../tests/unit/owner-cli.test.ts).

Every instruction comes from the SDK ([`sdk/src/index.ts`](../sdk/src/index.ts), [docs/sdk.md](sdk.md)); the CLI
builds no bytes of its own, and a test checks that.

## Setup

Copy `.env.example` to `.env` and set:

| Variable              | What                                                                   |
| --------------------- | ---------------------------------------------------------------------- |
| `SOLANA_RPC_URL`      | Solana RPC (default: the public mainnet endpoint)                      |
| `SOLANA_KEYPAIR_PATH` | The reserve owner's key (a JSON keypair file). Never the keeper's key. |
| `USDC_MINT`           | Optional mint override for a sandbox build. Default: mainnet USDC.     |

Every command takes `--hl 0x<address>`, the HyperCore address the reserve protects, and `--coin SOL|BTC|ETH`, the
market. Both are required on every call (there is no env fallback), so a stale `.env` value can never pick the wrong
reserve. One reserve exists per owner key, `--hl` address and `--coin` (F-30).

## Dry run by default

Every state-changing command prints what it will do and each instruction it would sign: the instruction name,
program id, and every account with its signer and writable flags. `init` also prints, in one line, every rule it
would set (coin, side, alarm, keeper, caps, shrink). It sends nothing. Add `--send` to sign and
send it, then the CLI prints `status`. Bad input (an amount that is not a plain positive decimal, has more
decimals than USDC's 6 or a price's 8, or overflows u64; an integer flag out of its u16/u32 range; a malformed `--hl`;
a missing or unknown `--coin` or `--side`; a flag given twice; an unknown flag or command; a bad `--keeper` key) prints the usage and exits 1 before the key file is read or the network is
touched.

## Commands

```bash
# create the reserve: which keeper may trigger rescues, which Pyth feed, the side and the alarm price
npm run reserve -- init --hl 0x.. --coin SOL --side long --alarm 65 --keeper <keeper pubkey>
#   optional caps: --per-rescue 50 --per-hour 100 --fee-cap 0.5 --tol-bps 50 --max-age 60 --cooldown 30
#                  --keeper-move-bps 1000, and --shrink to opt in to the 25% shrink fallback

npm run reserve -- deposit 25 --hl 0x.. --coin SOL        # move 25 USDC from the owner's USDC account into the vault
npm run reserve -- withdraw 25 --hl 0x.. --coin SOL       # take 25 USDC back to the owner's USDC account
npm run reserve -- set-alarm 64.5 --hl 0x.. --coin SOL    # move the alarm price
npm run reserve -- pause --hl 0x.. --coin SOL             # stop rescues
npm run reserve -- unpause --hl 0x.. --coin SOL           # resume them
npm run reserve -- status --hl 0x.. --coin SOL            # read only: every init rule, paused, vault balance, rescues
npm run reserve -- set-shrink on --hl 0x.. --coin SOL     # opt in to the 25% cut (off to opt out)
npm run reserve -- set-caps --per-hour 40 --hl 0x.. --coin SOL # change caps (--per-rescue, --per-hour, --fee-cap); the rest stay

npm run reserve -- deposit 25 --hl 0x.. --coin SOL --send # the same deposit, signed and sent
```

`--coin` and `--side` are required, so a short position can't get a long reserve by omission. Defaults: per-rescue
50 USDC and per-hour twice the per-rescue cap (CLI defaults, from the prototype); the rest from the SDK's
`DEFAULTS`: fee cap 0.5 USDC, tolerance 50 bps, price age 60 s, cooldown 30 s, keeper alarm move 1000 bps. Why
each: [docs/sdk.md](sdk.md).

`set-shrink` reads the reserve (it refuses if there is none) and sends `update_params` with the reserve's own params
and only `shrinkOptIn` changed; the dry run prints every rule it would write. The keeper reads the flag from the
reserve on each alarm, so the change applies from the next one.

## Safety rules

- **Withdraw works while paused.** Pausing never locks the money. To leave cleanly, `pause` first (no rescue can
  fire), then `withdraw` the balance. Tested in LiteSVM: "withdraw ... even while paused" in
  [`tests/program/owner.test.ts`](../tests/program/owner.test.ts).
- **The keeper can't withdraw.** `withdraw` requires the owner's signature (Anchor `has_one = owner`); any other key,
  the keeper's included, is rejected. The same test sends a withdraw from a non-owner key and gets the constraint
  error. The keeper can only trigger `rescue`, which pays only the `--hl` address fixed at `init`, and nudge the
  alarm by at most `--keeper-move-bps` from its anchor per hour.
- **The owner key is a hot key.** It sits on disk in `SOLANA_KEYPAIR_PATH`. Keep only the reserve's funds (and SOL
  for fees) on it.
- **Read the dry run before `--send`.** The owner is the only signer in every instruction this CLI builds; if the
  plan shows anything else, don't send.
- **`init` checks the recipient.** With a non-mainnet mint it refuses an `--hl` address with no Hyperliquid mainnet
  state, whose testnet credit would fail silently ([sandbox.md](sandbox.md#recipient-must-exist-on-hyperliquid-mainnet)),
  or one whose check fails (network error, bad answer); `--force-recipient` overrides. On mainnet it only notes a new
  account's 1 USDC activation fee.
