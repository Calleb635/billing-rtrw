#!/bin/bash
# ============================================================
#  UPDATE RINGAN (LOW CPU) - Billing RTRW & RADIUS System
#  Untuk Ubuntu / Armbian / Debian
# ============================================================

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

set -o pipefail
. scripts/use-node24.sh

echo ""
echo -e "${CYAN}${BOLD}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}${BOLD}║      UPDATE SYSTEM BILLING (LOW CPU MODE)        ║${NC}"
echo -e "${CYAN}${BOLD}╚══════════════════════════════════════════════════╝${NC}"
echo ""

# 1. Backup settings.json dan database sebelum update
echo -e "${BLUE}[INFO]${NC} Melindungi konfigurasi settings.json & database..."
cp settings.json settings.json.bak 2>/dev/null || true
[ -d "database" ] && cp -r database database.bak 2>/dev/null || true
echo -e "${GREEN}[OK]${NC} Backup tersimpan di settings.json.bak & database.bak"

# 2. Bersihkan stale git lock jika ada
[ -f ".git/index.lock" ] && rm -f ".git/index.lock" 2>/dev/null || true

# 3. Amankan perubahan lokal agar git pull tidak ditolak
git stash 2>/dev/null || true

# 4. Git Pull dari GitHub
echo -e "${BLUE}[INFO]${NC} Menarik pembaruan dari GitHub..."
HEAD_BEFORE=$(git rev-parse HEAD 2>/dev/null || echo "old")
git pull origin main 2>/dev/null || git pull 2>/dev/null || true
HEAD_AFTER=$(git rev-parse HEAD 2>/dev/null || echo "new")

# 5. Kembalikan settings.json lokal server agar konfigurasi tidak hilang
if [ -f "settings.json.bak" ]; then
  cp settings.json.bak settings.json 2>/dev/null || true
fi
if [ -d "database.bak" ] && [ -f "database.bak/billing.db" ]; then
  [ ! -f "database/billing.db" ] && cp database.bak/billing.db database/billing.db 2>/dev/null || true
fi
git stash pop 2>/dev/null || true

# 6. Kunci file konfigurasi & database lokal agar Git tidak pernah menimpa atau menolak update ke depannya
git update-index --skip-worktree settings.json 2>/dev/null || true
git update-index --skip-worktree database/billing.db 2>/dev/null || true
git update-index --skip-worktree data/wa-lid-map.json 2>/dev/null || true

# 4. Cek apakah package.json mengalami perubahan
PKG_CHANGED=false
if [ "$HEAD_BEFORE" != "old" ] && [ "$HEAD_BEFORE" != "$HEAD_AFTER" ]; then
  if git diff --name-only "$HEAD_BEFORE" "$HEAD_AFTER" 2>/dev/null | grep -Eq '^(package(-lock)?\.json|\.npmrc)$'; then
    PKG_CHANGED=true
  fi
fi

# 5. Update npm HANYA jika package.json berubah
if [ "$PKG_CHANGED" = true ] || ! "$billing_node" -e "new (require('better-sqlite3'))(':memory:').close()" 2>/dev/null; then
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
    GIT_CONFIG_VALUE_0=ssh://git@github.com/ "$billing_bin/npm" ci --omit=dev --no-audit --no-fund
fi
"$billing_node" -e "new (require('better-sqlite3'))(':memory:').close()"
if [ ! -x "$billing_bin/pm2" ]; then "$billing_bin/npm" install --global pm2@7; fi
export BILLING_NODE="$billing_node"
export BILLING_PM2_NAME=billing-rtrw
for candidate in billing-rtrw app-customer billing; do
  if "$billing_bin/pm2" describe "$candidate" >/dev/null 2>&1; then BILLING_PM2_NAME="$candidate"; break; fi
done
"$billing_bin/pm2" startOrRestart ecosystem.config.js --only "$BILLING_PM2_NAME" --update-env
"$billing_bin/pm2" save

echo ""
echo -e "${GREEN}${BOLD}Pembaruan Aplikasi Selesai dengan Aman!${NC}"
echo ""
