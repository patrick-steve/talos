# Docs index

Start with the [security model](security-model.md), then the topic you need. Each PRD says what one feature is, why
it exists and how it was checked.

## Topics

- [security-model.md](security-model.md): who can do what with the trader's money, every guard with its test, and the
  limits.
- [program.md](program.md): the Talos program's accounts, owner instructions and `rescue`.
- [cctp.md](cctp.md): the CCTP V2 Solana to HyperCore route, byte layout, `maxFee` rule and verifier.
- [alarm.md](alarm.md): the alarm rule, its floors and the Oct 10, 2025 alarm-timing replay.
- [oct10-replay.md](oct10-replay.md): the Oct 10, 2025 same-capital lanes replay (no backup, parked, rescue, shrink).
- [address-check.md](address-check.md): "Would Talos have saved you?": an address's real liquidations replayed with
  both moves, its data sources and limits.
- [keeper.md](keeper.md): the keeper's watcher, rescue executor, agent top-up and shrink, event stream, `agent-check`.
- [rescue-log.md](rescue-log.md): how live rescues are timed and logged, and the live runs so far.
- [sandbox.md](sandbox.md): the devnet-only judge sandbox build and its keeper crash endpoints.
- [deploy.md](deploy.md): the keeper VM, `scripts/deploy-keeper.sh`, its security choices, updates and logs.
- [sdk.md](sdk.md): the SDK a wallet calls to protect a position, with every default.
- [owner-cli.md](owner-cli.md): `npm run reserve`, the owner's CLI to create, fund, pause and empty a reserve.
- [sweep.md](sweep.md): the sweep back from HyperCore to Solana, fallback relay and receive verifier.
- [jupiter-cpi-proof.md](jupiter-cpi-proof.md): a program PDA can open a Jupiter Perps position request (roadmap).

## Design

- [design/DESIGN.md](design/DESIGN.md): the implemented design system: palette, type, gauge and logo, do's and don'ts.
- [design/PRODUCT.md](design/PRODUCT.md): users, purpose, brand personality, anti-references, design principles.
- [design/landing-brief.md](design/landing-brief.md): the landing page brief.
- [design/landing-story.md](design/landing-story.md): the approved scroll-told story layout for the landing.

## PRDs

- [TEMPLATE.md](prd/TEMPLATE.md): the template every PRD starts from.
- [F-00](prd/F-00-tooling.md): tooling, lint, CI, LiteSVM harness and program skeleton.
- [F-01](prd/F-01-reserve-owner.md): reserve account and owner instructions.
- [F-02](prd/F-02-cctp-encoding.md): CCTP V2 Solana to HyperCore encoding and the mainnet verifier.
- [F-03](prd/F-03-alarm-engine.md): alarm engine and the Oct 10 alarm-timing replay.
- [F-04](prd/F-04-cpi-proof.md): Jupiter Perps CPI proof as one command.
- [F-05](prd/F-05-rescue.md): `rescue`: fresh Pyth check, caps, on-chain hook, CCTP V2 CPI.
- [F-06](prd/F-06-sweep.md): sweep back from HyperCore to Solana.
- [F-07](prd/F-07-lanes-replay.md): Oct 10 same-capital lanes replay.
- [F-08](prd/F-08-keeper-watch.md): keeper position watcher and event stream.
- [F-09](prd/F-09-sandbox-program.md): judge sandbox program build (devnet-only mock price).
- [F-10](prd/F-10-sdk.md): SDK `protect`, `getReserve`, `onRescue`, `withdraw`, `setPaused`.
- [F-11](prd/F-11-keeper-rescue.md): keeper rescue executor, credit watch and agent actions.
- [F-12](prd/F-12-keeper-sandbox.md): keeper sandbox crash, reset and price endpoints.
- [F-13](prd/F-13-owner-cli.md): owner CLI for reserves.
- [F-14](prd/F-14-security-readme.md): this index, the security model and the final README.
- [F-15](prd/F-15-fee-drain-guard.md): fee-drain guard, `max_fee` at most 5% of the rescue and counted in the hourly cap.
- [F-16](prd/F-16-alarm-drift-guard.md): hourly bound on the keeper's total alarm drift.
- [F-17](prd/F-17-recipient-preflight.md): refuse a reserve whose HyperCore address can't receive (testnet needs mainnet state).
- [F-18](prd/F-18-live-run-log.md): the first mainnet transfer and devnet sandbox runs, and the dry-run blockhash fix.
- [F-19](prd/F-19-server-deploy.md): keeper server deploy, one script and docs for a Linux VM.
- [F-20](prd/F-20-sandbox-cut.md): the sandbox shows the cut, trimming the simulated position after the backup is spent.
- [F-21](prd/F-21-app-shell.md): frontend shell: `app/`, design tokens, type, the shield logo and gauge.
- [F-22](prd/F-22-landing-story.md): landing scroll story, scenes 1-6 on real Oct 10 data.
- [F-26](prd/F-26-landing-polish.md): landing polish: the story chart as an instrument with choreographed motion, the check's payoff.
- [F-27](prd/F-27-landing-v3.md): landing v3: the static story page at /, the Caddy and Vercel web deploy, the testnet lifetime credit-cap guard.
- [F-28](prd/F-28-terminal.md): the Talos terminal at /sandbox: position, live chart, backup, Crash, the rescue and the keeper's log.
- [F-29](prd/F-29-sim-credit.md): the sandbox completes the rescue with a simulated credit once Circle's forward is COMPLETE.
- [F-30](prd/F-30-reserve-per-market.md): one reserve per market: the Pyth feed joins the reserve's address, so one account protects several positions.
- [F-31](prd/F-31-keeper-signup.md): keeper sign-up: an agent per trader in an encrypted store, the approval checked on Hyperliquid, reserves found on chain.
- [F-34](prd/F-34-keeper-dashboard.md): keeper side of the dashboard: the event stream filtered per reserve, a bounded history per reserve, and `GET /health`.
- [F-32](prd/F-32-solana-wallet.md): the app's Solana side: wallet connect, the keeper's config, protect in one transaction, the owner's reserves, withdraw and pause.
- [F-33](prd/F-33-hl-onboarding.md): onboarding at /app: connect both wallets, approve the Talos agent, pick a position and fund its backup.
- [F-35](prd/F-35-landing-reposition.md): the landing repositioned around "Trade anywhere. Keep your money on Solana."
- [F-36](prd/F-36-onboarding-wiring.md): the onboarding wired to the Solana wallet layer, with an alarm-zone warning.
- [F-37](prd/F-37-dashboard.md): the trader dashboard at /dashboard: each reserve live, the rescue log, withdraw, pause, the sweep back.
- [F-38](prd/F-38-landing-watch.md): the landing says connect, protect, then watch it live on your dashboard.
- [F-39](prd/F-39-wallet-send.md): the app signs with the wallet and sends through its own RPC, so a wallet on mainnet cannot strand a devnet transaction.
- [F-40](prd/F-40-reapprove.md): after a reload, an agent Hyperliquid already lists is not signed again.
- [F-41](prd/F-41-topup-caps-connect-timeout.md): a top-up raises the caps to the whole backup, and a wallet connect that never answers ends after 45 s.
- [F-42](prd/F-42-judge-path.md): "Try it in 60 seconds" on /sandbox (connect, protect, crash, dashboard) and the terminal streams only the sandbox reserve.
- [F-43](prd/F-43-dashboard-redesign.md): the dashboard laid out for "am I safe?": distance to liquidation and the backup up front, one action bar.
- [F-44](prd/F-44-full-width.md): /dashboard and /app at full width.
- [F-25](prd/F-25-design-system-v2.md): design system v2: chart layer, gauge outcomes and size, form tokens, bounded motion, small logo.
- [F-23](prd/F-23-address-check.md): "Would Talos have saved you?" check, replaying an address's real liquidations.
- [F-24](prd/F-24-landing-rest-sandbox.md): landing scenes 7-12, the /sandbox rescue moment, and the app served from the server.
