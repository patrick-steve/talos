#!/usr/bin/env bash
# Deploy the Talos keeper to an Ubuntu 24.04 VM over SSH: swap, Node 24, Caddy (HTTPS), the keeper as a systemd
# service and its own keeper key. Every step is idempotent, so re-running it is the update. See docs/deploy.md.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $0 HOST [SSH_KEY]   (SSH_USER defaults to azureuser)" >&2
  exit 1
fi
HOST=$1
SSH_USER=${SSH_USER:-azureuser}
# Keepalives: npm ci on a 1 GiB box can sit quiet for minutes.
SSH_OPTS=(-o ServerAliveInterval=30)
if [[ $# -eq 2 ]]; then SSH_OPTS+=(-i "$2"); fi
# A bare IPv4 address gets a free sslip.io name so Caddy can get a certificate for it; anything else is used as is.
if [[ $HOST =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then SITE="${HOST//./-}.sslip.io"; else SITE=$HOST; fi

ssh_() { ssh "${SSH_OPTS[@]}" "$SSH_USER@$HOST" "$@"; }
# Run stdin as root on the server; the heredocs below are quoted, so values arrive only as these arguments.
remote() {
  local args=
  if (($#)); then args=$(printf '%q ' "$@"); fi
  ssh_ "sudo bash -s -- $args"
}

# Resolve the commit before touching the server, so a broken git stops here. Only committed files leave this machine
# (git archive HEAD ships the whole tree from any subfolder): .env, key files and local configs are never in HEAD.
rev=$(git rev-parse --short HEAD)

echo "== base: swap, Node 24, Caddy, user talos"
remote <<'REMOTE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if [[ -z $(swapon --show) ]]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi
if [[ $(node -v 2>/dev/null) != v24* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key |
    gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt >/etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update && apt-get install -y caddy
fi
id talos >/dev/null 2>&1 || useradd --system --home-dir /opt/talos --shell /usr/sbin/nologin talos
install -d -o talos -g talos /opt/talos
install -d -o talos -g talos -m 700 /opt/talos/keys
REMOTE

echo "== ship: git archive $rev, npm ci, build the app"
remote <<'REMOTE'
rm -rf /opt/talos/app.new && install -d -o talos -g talos /opt/talos/app.new
REMOTE
git archive --format=tar HEAD | ssh_ "sudo -u talos tar -x -C /opt/talos/app.new"
remote <<'REMOTE'
set -euo pipefail
cd /opt/talos/app.new
sudo -u talos -H npm ci --no-audit --no-fund
# The web app Caddy serves from app/dist; built here so the box serves the commit it runs.
sudo -u talos -H npm ci --prefix app --no-audit --no-fund
sudo -u talos -H npm run build --prefix app
rm -rf /opt/talos/app && mv /opt/talos/app.new /opt/talos/app
REMOTE

echo "== state: config, rescue log, keeper key"
remote "$SSH_USER" <<'REMOTE'
set -euo pipefail
home=$(getent passwd "$1" | cut -d: -f6)
cfg=/opt/talos/keeper-config.json key=/opt/talos/keys/keeper.json log=/opt/talos/rescue-log.jsonl
cd /opt/talos/app
# Stop the keeper first, so a hand-made unit can't crash-loop on, or write into, the files moved below.
systemctl stop talos-keeper 2>/dev/null || true
# Adopt what a hand setup left in the SSH user's home, so the keeper keeps its pubkey and rescue history.
if [[ ! -f $cfg ]]; then
  if [[ -f $home/keeper-config.json ]]; then mv "$home/keeper-config.json" "$cfg"; else cp keeper/config.sandbox.example.json "$cfg"; fi
fi
if [[ ! -f $log && -f $home/rescue-log.jsonl ]]; then mv "$home/rescue-log.jsonl" "$log"; fi
node -e 'const fs = require("fs"), [f, log] = process.argv.slice(1), c = JSON.parse(fs.readFileSync(f, "utf8"));
  c.rescueLog = log; fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");' "$cfg" "$log"
if [[ ! -f $key ]]; then
  if [[ -f $home/keys/keeper-devnet.json ]]; then
    mv "$home/keys/keeper-devnet.json" "$key"
  else
    sudo -u talos node -e 'const { Keypair } = require("@solana/web3.js");
      require("fs").writeFileSync(process.argv[1], JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });' "$key"
  fi
fi
touch "$log" && chown talos:talos "$cfg" "$log" "$key" && chmod 600 "$key"
echo "keeper pubkey: $(node -e 'const { Keypair } = require("@solana/web3.js"), fs = require("fs");
  console.log(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.argv[1], "utf8")))).publicKey.toBase58());' "$key")"
if grep -q '<' "$cfg"; then
  echo "edit $cfg on the server (replace every <...> placeholder), then re-run" >&2
  exit 1
fi
REMOTE

echo "== services: Caddy for $SITE, talos-keeper"
remote "$SITE" <<'REMOTE'
set -euo pipefail
cd /opt/talos/app
# Validate before installing, so a bad render never replaces the working Caddyfile.
tmp=$(mktemp)
sed "s/{{HOST}}/$1/" deploy/Caddyfile.template >"$tmp"
caddy validate --config "$tmp" --adapter caddyfile
install -m 644 "$tmp" /etc/caddy/Caddyfile && rm -f "$tmp"
install -m 644 deploy/talos-keeper.service /etc/systemd/system/talos-keeper.service
systemctl daemon-reload
systemctl enable talos-keeper caddy
systemctl restart talos-keeper caddy
sleep 3
systemctl --no-pager status talos-keeper
REMOTE
echo "app: https://$SITE  keeper: https://$SITE/api/events"
