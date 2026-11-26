# F-19: Keeper server deploy

**Task:** B-02 · **Depends on:** F-17 · **PR:** [#19](https://github.com/patrick-steve/talos/pull/19)

## What it is

One script, `scripts/deploy-keeper.sh HOST [SSH_KEY]`, that turns a fresh Ubuntu 24.04 VM into the public Talos keeper:
swap, Node 24, Caddy with automatic HTTPS, the keeper as a systemd service, and a keeper key made on the server. Re-run
it to update. `docs/deploy.md` says what runs where and why it is safe to leave public.

## Why the system needs it

The judge sandbox keeper now runs on an Azure for Students VM (Ubuntu 24.04, East Asia, 1 GiB RAM + 2 GiB swap,
`52.175.126.142`, HTTPS at `https://52-175-126-142.sslip.io`), set up by hand. Pyth Hermes is unreachable from the
home network (B-02), so the keeper must live on a box, and the hand setup is neither reviewed nor repeatable. Users:
the keeper operator (deploys and updates), judges (press crash/reset on the public endpoint), reviewers (check that no
key leaves the dev machine).

## Scope

**In:**

- `deploy/Caddyfile.template`: `{{HOST}} { reverse_proxy 127.0.0.1:8787 { flush_interval -1 } }` (no buffering, so
  SSE events stream), the live file with the host replaced by a placeholder.
- `deploy/talos-keeper.service`: `User=talos`, `WorkingDirectory=/opt/talos/app`,
  `Environment=KEEPER_CONFIG=/opt/talos/keeper-config.json`, `KEEPER_KEYPAIR_PATH=/opt/talos/keys/keeper.json`,
  `ExecStart=/opt/talos/app/node_modules/.bin/tsx keeper/src/main.ts`, `Restart=always`, `RestartSec=5`,
  `After/Wants=network-online.target`.
- Config: reuse `keeper/config.sandbox.example.json` (same shape as the live config except `rescueLog`); no
  `deploy/keeper-config.sandbox.json` copy.
- `scripts/deploy-keeper.sh` (bash, `set -euo pipefail`), each step idempotent, run from the dev machine over `ssh`:
  1. 2 GiB `/swapfile` if no swap is active (1 GiB RAM can't `npm ci`).
  2. Node 24 from NodeSource if `node -v` is not v24; Caddy from its official apt repo if absent.
  3. System user `talos` (no login shell, no sudo) and `/opt/talos/{app,keys}`.
  4. Ship `git archive HEAD | ssh ... tar -x` into a fresh `/opt/talos/app` (never the working tree, so `.env`,
     `keys/`, `*-keypair.json` and `keeper/config.json` never leave), then `npm ci` as `talos`.
  5. Config: if `/opt/talos/keeper-config.json` is absent, adopt the SSH user's `~/keeper-config.json` (the live box)
     or copy the sandbox example; set `rescueLog` to `/opt/talos/rescue-log.jsonl` so redeploys keep it. Refuse to
     start while it still holds `<` placeholders, printing what to edit.
  6. Keeper key: if `/opt/talos/keys/keeper.json` is absent, adopt the SSH user's `~/keys/keeper-devnet.json` (moved
     on the same box, so the live keeper pubkey is kept) or generate one there with `@solana/web3.js` (mode 600,
     owner `talos`). Print its pubkey. The deployer key is never read or copied.
  7. Render the Caddyfile with HOST, or `<ip-with-dashes>.sslip.io` when HOST is an IPv4 address; install the unit;
     `daemon-reload`, enable, restart both; print `systemctl status` and the URL.
- `docs/deploy.md`, linked from `docs/README.md`; one line in `docs/keeper.md` pointing to it.
- `tests/unit/deploy.test.ts`.

**Out (and where it goes instead):**

- Running the script against the live server or any SSH: the operator re-runs it after merge (B-02 stays open until
  then). This PR is files, docs and a dry check only.
- Creating the VM, the NSG rules (22/80/443) and the static IP: Azure portal steps, written in `docs/deploy.md`, not
  scripted (no Azure CLI dependency).
- Funding the keeper key with devnet SOL and setting it as the reserve's keeper: operator steps (owner CLI, B-03).
- Mainnet keeper on the box (agent keys, real funds): not before B-15; the doc says the box runs the devnet sandbox.
- Log shipping, monitoring, a firewall inside the VM (`ufw`): the Azure NSG already limits ports; follow-up if needed.
- Marketing row: the public HTTPS sandbox URL, once the operator has redeployed with the script.

## Design

Files after this PR: `deploy/Caddyfile.template`, `deploy/talos-keeper.service`, `scripts/deploy-keeper.sh`,
`docs/deploy.md`, `tests/unit/deploy.test.ts`, edits to `docs/README.md` and `docs/keeper.md`, this PRD.

- Remote steps run as one `ssh "$HOST" sudo bash -s` heredoc per phase with values passed as arguments, so the script
  stays one readable file; `SSH_KEY` adds `-i`. SSH user defaults to `azureuser` (`SSH_USER` overrides).
- Keeper port 8787 is `eventsPort`'s default (`keeper/src/config.ts`); the keeper binds `127.0.0.1`
  (`keeper/src/events.ts`), so only Caddy is public. Caddy gets the certificate from Let's Encrypt for the sslip.io
  name on first request ([Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https),
  [sslip.io](https://sslip.io)).
- Sources: [NodeSource](https://github.com/nodesource/distributions), [Caddy apt install](https://caddyserver.com/docs/install#debian-ubuntu-raspbian).
- `docs/deploy.md`: what runs where (dev machine: deployer key, program deploys; VM: keeper, Caddy); security choices
  (separate keeper key holding only devnet SOL for fees; deployer/upgrade key never leaves the dev machine; public
  `POST /crash /reset /price` are meant for judges and can only spend devnet test USDC within the reserve's caps and
  cooldown, see `docs/sandbox.md`; Caddy auto-HTTPS; NSG ports 22/80/443 only); update = re-run the script; logs =
  `journalctl -u talos-keeper -f`, rescue lines in `/opt/talos/rescue-log.jsonl`; cost (Azure for Students free
  B-series hours; the static public IP draws a little credit).

## Done when

- [ ] `bash -n scripts/deploy-keeper.sh` passes (`tests/unit/deploy.test.ts`, skipped when no bash on PATH).
- [ ] The script starts with `set -euo pipefail`, ships with `git archive HEAD`, and never names the deployer key
      (`id.json`, `keys/` on the dev side) or `scp`s a key (`tests/unit/deploy.test.ts`).
- [ ] The unit runs `tsx keeper/src/main.ts` as `User=talos` (not root), sets `KEEPER_CONFIG` and
      `KEEPER_KEYPAIR_PATH`, `Restart=always` (`tests/unit/deploy.test.ts`).
- [ ] The Caddyfile template has the host placeholder, `reverse_proxy 127.0.0.1:<default eventsPort>` read from
      `keeper/src/config.ts`, and `flush_interval -1` (`tests/unit/deploy.test.ts`).
- [ ] `docs/deploy.md` is linked from `docs/README.md` and its links resolve (`tests/unit/docs.test.ts`).
- [ ] `shellcheck scripts/deploy-keeper.sh` is clean, if shellcheck is available in WSL (it was not at PRD time;
      the PR says which).

## Checks that gate the PR

`lint` (Prettier covers the markdown), `typecheck`, `test:unit`. `test:program` and `lint:rust` are unaffected (no
program change) but run as part of `npm run check`. Feature-specific: `bash -n` and, if installed, `shellcheck`.

## Risks and open questions

- Moving the live box from `azureuser` paths to `/opt/talos` changes the service on first re-run; the key and config
  are adopted, not regenerated, so the keeper pubkey stays the reserve's keeper. `docs/keeper-events.jsonl` inside the
  app dir is lost per redeploy (the SSE replay buffer is in memory anyway).
- 1 GiB RAM: `npm ci` needs the swap, so swap is step 1.
- sslip.io and Let's Encrypt are third-party; if either is down the endpoint falls back to no HTTPS. A custom domain
  is passed as HOST.
- The public sandbox endpoints are unauthenticated by design; their blast radius is the devnet reserve's caps.

## Plan

Steps 1, 2 and 4 are independent; 3 needs 1 and 2 (it installs them); 5 needs 1-3; 6 needs 4; 7 is last.

1. **`deploy/talos-keeper.service`** (~16 lines): the live unit with `User=talos`, `/opt/talos` paths,
   `KEEPER_CONFIG=/opt/talos/keeper-config.json`, `KEEPER_KEYPAIR_PATH=/opt/talos/keys/keeper.json`,
   `ExecStart=/opt/talos/app/node_modules/.bin/tsx keeper/src/main.ts`, `Restart=always`, `RestartSec=5`,
   `After/Wants=network-online.target`, `WantedBy=multi-user.target`.
2. **`deploy/Caddyfile.template`** (~5 lines): the live Caddyfile with `{{HOST}}` in place of the sslip.io name.
3. **`scripts/deploy-keeper.sh`** (~90 lines): `set -euo pipefail`; parse `HOST [SSH_KEY]`, `SSH_USER` default
   `azureuser`; `ssh_()` wrapper adding `-i` when given; derive `SITE` (`a.b.c.d` -> `a-b-c-d.sslip.io`, else HOST).
   Remote phases, each a `sudo bash -s` heredoc with values as `"$@"` arguments, quoted heredoc so nothing expands
   locally:
   - base: swapfile (2 GiB, fstab line) if `swapon --show` is empty; NodeSource `setup_24.x` + `nodejs` unless
     `node -v` starts `v24`; Caddy keyring + list + `apt-get install caddy` unless `command -v caddy`; a
     system user `talos` (`useradd --system`, shell `nologin`, home `/opt/talos`) unless `id talos`; `install -d` app/keys (keys 700).
   - ship: `git archive HEAD` piped over `ssh_` into `tar -x` in a fresh `/opt/talos/app.new`, then swap `app.new` -> `app`, `chown -R talos`, `sudo -u talos npm ci` (dev deps kept:
     `tsx` is one).
   - state: adopt `~$SSH_USER/keeper-config.json` or copy `keeper/config.sandbox.example.json` when
     `/opt/talos/keeper-config.json` is absent; set `rescueLog` with `node -e` (JSON in, JSON out); adopt
     `~$SSH_USER/keys/keeper-devnet.json` (mv) or generate with `node -e` + `@solana/web3.js` `Keypair.generate()`
     from the app dir, `chmod 600`, `chown talos`; print the pubkey; exit 1 with the path to edit if the config still
     contains `<`.
   - services: from the shipped `/opt/talos/app/deploy/`, `sed "s/{{HOST}}/$SITE/"` the template into
     `/etc/caddy/Caddyfile` and install the unit (same name as the hand-made one, so it is overwritten);
     `daemon-reload`, `enable`, `restart talos-keeper caddy`, `systemctl --no-pager status talos-keeper`, print
     `https://$SITE`.

   The deployer key path (`id.json`) and `scp` are never mentioned.

4. **`docs/deploy.md`** (~60 lines): what runs where; first deploy (Azure VM size, NSG 22/80/443, static IP, then
   the script); the keeper-key step (fund with devnet SOL, set as the reserve's keeper via the owner CLI);
   security choices (as in Design); update = re-run; logs (`journalctl -u talos-keeper -f`,
   `/opt/talos/rescue-log.jsonl`); cost; the live box's one-time move from `azureuser` paths.
5. **`tests/unit/deploy.test.ts`** (~45 lines), reads files only except `bash -n`:
   - `bash -n scripts/deploy-keeper.sh` exits 0 (`spawnSync`; `{ skip }` when `bash --version` fails).
   - script text: contains `set -euo pipefail` and `git archive`, has no `id.json`, no `scp`, no `keys/` outside the
     server-side `~/keys/keeper-devnet.json` adoption (assert every `keys/` match is that path or `/opt/talos/keys`).
   - unit: `User=talos`, no `User=root`, `ExecStart=` ends `tsx keeper/src/main.ts`, both `Environment=` keys,
     `Restart=always`.
   - Caddyfile: contains `{{HOST}}`, `reverse_proxy 127.0.0.1:<n>` where `n` is the `eventsPort` default parsed from
     `keeper/src/config.ts` (`posInt("eventsPort", c.eventsPort, 8787)`), and `flush_interval -1`.
   - guard: the script's `sed` placeholder equals the template's (`{{HOST}}` in both).
6. **Docs links**: `docs/README.md` gets `- [deploy.md](deploy.md): ...` (existing `docs.test.ts` then covers it);
   one line under `## Live wiring` in `docs/keeper.md` pointing to `deploy.md`. ~2 lines.
7. **Checks**: `npm run lint`, `typecheck`, `test:unit`, `bash -n`; `shellcheck` if installed in WSL (not at PRD
   time; the PR says so). No SSH, no run against the live box.

Rough total: ~220 lines, about half docs.
