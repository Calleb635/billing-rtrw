#!/usr/bin/env bash
set -eo pipefail
cd "$(dirname "$0")"

# Native modules can fall back to compilation on machines without prebuilt binaries.
privilege=()
if [ "$(id -u)" -ne 0 ]; then privilege=(sudo); fi
"${privilege[@]}" apt-get update
"${privilege[@]}" apt-get install -y git curl ca-certificates build-essential python3
. scripts/use-node24.sh
nvm alias default 24
if [ ! -f .env ]; then cp env-example.txt .env; fi

# Fetch public git dependencies over HTTPS, including on servers without SSH keys.
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
  GIT_CONFIG_VALUE_0=ssh://git@github.com/ "$billing_bin/npm" ci --omit=dev --no-audit --no-fund
"$billing_node" -e "const db = new (require('better-sqlite3'))(':memory:'); console.log('SQLite OK:', db.prepare('SELECT 1 AS ok').get().ok); db.close()"

if [ ! -x "$billing_bin/pm2" ]; then "$billing_bin/npm" install --global pm2@7; fi
export BILLING_PM2_NAME=billing-rtrw
export BILLING_NODE="$billing_node"
"$billing_bin/pm2" startOrRestart ecosystem.config.js --only billing-rtrw --update-env
port="$("$billing_node" -p "Number(require('./settings.json').server_port || 3001)")"
for attempt in {1..30}; do
  pid="$("$billing_bin/pm2" pid billing-rtrw)"
  if [ -n "$pid" ] && [ "$(readlink "/proc/$pid/exe" || true)" = "$billing_node" ] &&
     curl -fsS --max-time 2 "http://127.0.0.1:$port/health" >/dev/null 2>&1 &&
     curl -fsSL --max-time 3 "http://127.0.0.1:$port/admin/login" | grep -F 'id="login-username"' >/dev/null; then
    "$billing_bin/pm2" save
    echo "Billing siap. Node $("$billing_node" -v), panel admin: http://IP-SERVER:$port/admin"
    exit 0
  fi
  sleep 1
done
echo "Billing belum siap. Periksa: pm2 logs billing-rtrw --lines 40 --nostream" >&2
exit 1
