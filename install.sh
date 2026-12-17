#!/usr/bin/env bash
set -eo pipefail
cd "$(dirname "$0")"

# Native modules can fall back to compilation on machines without prebuilt binaries.
privilege=()
if [ "$(id -u)" -ne 0 ]; then privilege=(sudo); fi
"${privilege[@]}" apt-get update
"${privilege[@]}" apt-get install -y git curl ca-certificates build-essential python3 iproute2
if [[ "${BILLING_VPN:-1}" == 1 ]]; then
  "${privilege[@]}" bash scripts/install-vpn.sh "$(id -un)"
fi
. scripts/use-node24.sh
nvm alias default 24
if [ ! -f .env ]; then cp env-example.txt .env; fi

# Fetch public git dependencies over HTTPS, including on servers without SSH keys.
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
  GIT_CONFIG_VALUE_0=ssh://git@github.com/ "$billing_bin/npm" ci --omit=dev --no-audit --no-fund

if [ ! -x "$billing_bin/pm2" ]; then "$billing_bin/npm" install --global pm2@7; fi
# Initialize the actual billing database and exercise the query used by Admin → Pelanggan.
"$billing_node" - <<'NODE'
try {
  const db = require('./config/database');
  try {
    require('./services/billingItemsService').listCatalog();
    console.log('Database billing siap: billing_catalog berhasil dibaca.');
  } finally {
    db.close();
  }
} catch (error) {
  console.error('Gagal menyiapkan database billing:', error.message);
  process.exit(1);
}
// settingsManager keeps a file watcher open in the long-running application.
process.exit(0);
NODE

export BILLING_PM2_NAME=billing-rtrw
export BILLING_NODE="$billing_node"
"$billing_bin/pm2" startOrRestart ecosystem.config.js --only billing-rtrw --update-env
port="$("$billing_node" -p "Number(require('./settings.json').server_port || 3001)")"
uses_billing_database() {
  local fd
  for fd in "/proc/$1/fd/"*; do
    if [[ "$fd" -ef database/billing.db ]]; then return 0; fi
  done
  return 1
}

for attempt in {1..30}; do
  pid="$("$billing_bin/pm2" pid billing-rtrw)"
  if [ -n "$pid" ] && [ "$(readlink "/proc/$pid/exe" || true)" = "$billing_node" ] &&
     uses_billing_database "$pid" &&
     ss -H -ltnp "sport = :$port" | grep -F "pid=$pid," >/dev/null &&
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
