# Talos

Backup USDC for Hyperliquid perps, kept in your own Solana wallet. When a position nears liquidation, Talos
sends the backup into your Hyperliquid perps balance over Circle's CCTP V2 fast transfer.

> Unaudited, experimental hackathon code. Work in progress: features land one PR at a time
> (see [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/prd/](docs/prd/)).

## Docs

- [docs/cctp.md](docs/cctp.md): the CCTP V2 Solana to HyperCore route, byte layout, maxFee rule and verifier.
- [docs/sweep.md](docs/sweep.md): the sweep back from HyperCore to Solana, fallback relay and receive verifier.

## Build and test

Node 24, Rust, the Solana CLI and Anchor 1.x. On Windows, run everything inside WSL (LiteSVM has no Windows build):

```bash
wsl -e bash -lc 'source ~/.cargo/env; export PATH=$HOME/node24/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH; cd /mnt/c/Users/patri/Documents/dev3pack/talos && bash'
```

```bash
npm install
anchor build --arch v0        # target/deploy/talos.so (SBPF v0: LiteSVM 0.8 can't load v3)
npm run fetch:fixtures        # Circle's .so files into tests/fixtures/mainnet/, and refreshes the committed JSON state
npm run fetch:fixtures:devnet # same for tests/fixtures/devnet/ (git checkout tests/fixtures keeps the pinned state)
npm run check                 # lint, typecheck, unit tests, cargo fmt + clippy, LiteSVM program tests
```

CI runs lint, typecheck, unit tests and the Rust checks. It skips `test:program`, which needs the Solana toolchain and
an `anchor build`; run it locally before opening a PR.

## License

Apache-2.0.
