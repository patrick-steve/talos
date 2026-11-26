# Talos

Backup USDC for Hyperliquid perps, kept in your own Solana wallet. When a position nears liquidation, Talos
sends the backup into your Hyperliquid perps balance over Circle's CCTP V2 fast transfer.

> Unaudited, experimental hackathon code. Work in progress: features land one PR at a time
> (see [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/prd/](docs/prd/)).

## Docs

- [docs/cctp.md](docs/cctp.md): the CCTP V2 Solana to HyperCore route, byte layout, maxFee rule and verifier.
- [docs/sweep.md](docs/sweep.md): the sweep back from HyperCore to Solana, fallback relay and receive verifier.
- [docs/sdk.md](docs/sdk.md): the SDK a wallet uses to protect a position, with every default and why.
- [docs/owner-cli.md](docs/owner-cli.md): `npm run reserve`, the owner's CLI to create, fund, pause and empty a reserve.

## For wallets

A "Protect this position" toggle is one call and one signature. `protect` builds the instructions that create the
trader's reserve (caps, alarm, keeper) and deposit the backup USDC; the wallet signs them. `onRescue` reports each
rescue. You supply `connection`, `wallet`, the trader's HyperCore address `hlUser`, the `keeper` public key and
`notify`. The same block runs in `tests/program/sdk.test.ts`. The full API is in [docs/sdk.md](docs/sdk.md).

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

## Build and test

Node 24, Rust, the Solana CLI and Anchor 1.x. On Windows, run everything inside WSL (LiteSVM has no Windows build):

```bash
wsl -e bash -lc 'source ~/.cargo/env; export PATH=$HOME/node24/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH; cd /mnt/c/Users/patri/Documents/dev3pack/talos && bash'
```

```bash
npm install
npm run build:sandbox         # target/deploy/talos_sandbox.so, then talos.so (anchor build --arch v0: LiteSVM 0.8 can't load SBPF v3)
npm run fetch:fixtures        # Circle's .so files into tests/fixtures/mainnet/, and refreshes the committed JSON state
npm run fetch:fixtures:devnet # same for tests/fixtures/devnet/ (git checkout tests/fixtures keeps the pinned state)
npm run check                 # lint, typecheck, unit tests, cargo fmt + clippy, LiteSVM program tests
```

CI runs lint, typecheck, unit tests and the Rust checks. It skips `test:program`, which needs the Solana toolchain and
`npm run build:sandbox` (rerun it after every program change); run it locally before opening a PR.

## License

Apache-2.0.
