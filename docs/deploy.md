# Keeper server deploy

The judge sandbox keeper runs on a small Linux VM behind HTTPS. `scripts/deploy-keeper.sh HOST [SSH_KEY]` sets the VM
up from nothing and, re-run, updates it. The live box is an Azure for Students VM (Ubuntu 24.04, East Asia, 1 GiB RAM
plus 2 GiB swap) at `52.175.126.142`, served as `https://52-175-126-142.sslip.io`. It runs the devnet sandbox only.

## What runs where

| Where       | What                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Dev machine | The deployer and upgrade-authority key, program deploys, the owner CLI, and this script (it only needs `git` and `ssh`).  |
| VM          | `talos-keeper` (systemd, user `talos`, code in `/opt/talos/app`), Caddy on 80/443, the keeper key in `/opt/talos/keys`.   |
| VM files    | `/opt/talos/keeper-config.json` (the sandbox config), `/opt/talos/rescue-log.jsonl`, `/opt/talos/keys/keeper.json` (600). |

The keeper binds `127.0.0.1:8787` (`eventsPort`), so only Caddy is reachable from outside. Caddy serves one name for
both ([deploy/Caddyfile.template](../deploy/Caddyfile.template)): `/api/*` goes to the keeper with the prefix stripped
(`/api/events` is the keeper's `/events`, `/api/crash` its `/crash`), with `flush_interval -1` so the SSE event stream
is not buffered; every other path is the web app built into `/opt/talos/app/app/dist`, and a path that is not a file
(`/sandbox`) falls back to `index.html`; `/app` (the onboarding, [F-33](prd/F-33-hl-onboarding.md)) is `app.html`
and `/dashboard` ([F-37](prd/F-37-dashboard.md)) is `dashboard.html`.
The sandbox, onboarding and dashboard pages all read `VITE_KEEPER_URL` (default `https://52-175-126-142.sslip.io/api`):
the dashboard's event stream and `/health` polls go there too. Caddy also gets a Let's Encrypt certificate on its own ([Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)).
A bare IPv4 HOST becomes `<ip-with-dashes>.sslip.io` ([sslip.io](https://sslip.io)), a name that resolves to that IP;
pass a domain as HOST to use your own.

## First deploy

1. In the Azure portal, create an Ubuntu 24.04 VM in a free B-series size, with SSH key login for `azureuser`.
   Make its public IP static. In the network security group, allow inbound 22, 80 and 443 only.
2. From a clean checkout of the commit to ship, in a shell where `git` works on it (Git Bash for a worktree made
   on Windows): `bash scripts/deploy-keeper.sh <ip> ~/.ssh/<vm key>` (`SSH_USER`
   overrides `azureuser`). It adds swap, Node 24 ([NodeSource](https://github.com/nodesource/distributions)), Caddy
   ([apt repo](https://caddyserver.com/docs/install#debian-ubuntu-raspbian)) and the `talos` user, ships the code,
   runs `npm ci`, builds the app (`npm ci --prefix app`, `npm run build --prefix app`), then writes the config and the keeper key if they are missing.
3. On a fresh box the config is `keeper/config.sandbox.example.json` and the script stops, naming the file: fill in
   the `<...>` placeholders there ([sandbox.md](sandbox.md)) and re-run.
4. The script prints the keeper pubkey. Send it a little devnet SOL for fees, and pass it as `--keeper` when the
   sandbox reserve is created ([owner-cli.md](owner-cli.md)).

## Security choices

- **A separate keeper key.** It is made on the VM and never leaves it. It holds only devnet SOL for transaction fees,
  and the program lets it do no more than trigger `rescue` to the reserve's fixed HyperCore address and nudge the alarm
  within its hourly bound ([security-model.md](security-model.md)). On the sandbox build this box runs it also sets
  the reserve's mock price (that is what `/crash` does), so it can fire a rescue at any time, but still only to the
  fixed address and within the per-rescue and hourly caps and the cooldown. It can't withdraw.
- **The deployer key never leaves the dev machine.** The script ships `git archive HEAD`, never the working tree, so
  `.env`, `keys/`, `*-keypair.json` and local configs can't be sent, and it never reads or copies a key.
- **Public sandbox buttons, on purpose.** `POST /api/crash`, `/api/reset` and `/api/price` are for judges and need no login. They
  move only the devnet mock price; the rescue they trigger spends devnet test USDC within the reserve's per-rescue and
  hourly caps and its cooldown ([sandbox.md](sandbox.md)).
- **Small surface.** The keeper runs as an unprivileged system user with no shell, behind Caddy's automatic HTTPS, and
  the NSG opens only 22, 80 and 443.

## Update, logs, cost

- **Update:** commit, then re-run the script. It is idempotent: it ships the new HEAD, runs `npm ci` and builds the app
  before swapping the code in, keeps the config, key and rescue log, and restarts the service.
- **Logs:** `journalctl -u talos-keeper -f` on the VM; one line per rescue in `/opt/talos/rescue-log.jsonl`
  ([rescue-log.md](rescue-log.md)); `systemctl status talos-keeper caddy` for health.
- **Cost:** Azure for Students covers the free B-series VM hours; the static public IP draws a little credit.

## Moving the hand-made box

The live VM was set up by hand under `/home/azureuser` (code in `~/talos`, key in `~/keys/keeper-devnet.json`). The
first run of the script moves the key, `~/keeper-config.json` and `~/rescue-log.jsonl` into `/opt/talos`, so the keeper
keeps its pubkey and history, and replaces the hand-made `talos-keeper` unit. `~/talos` can be deleted afterwards.
