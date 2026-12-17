#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ $(id -u) == 0 ]] || { echo 'Jalankan dengan sudo bash scripts/install-vpn.sh'; exit 1; }
account=${1:-${SUDO_USER:-root}}
[[ "$account" =~ ^[a-z_][a-z0-9_-]*$ ]] && id "$account" >/dev/null || exit 1
# Preflight before packages or system files change. A partial checkout may
# lack the helper even when the exact release blob is present in local Git.
helper="$script_dir/billing-vpn.py"
work=$(mktemp -d)
trap 'rm -f -- "$work/helper" "$work/sudoers"; rmdir -- "$work"' EXIT
if [[ ! -e "$helper" && ! -L "$helper" ]]; then
  git_read=(git --no-replace-objects -C "$script_dir/..")
  if [[ "$account" != root ]]; then
    git_read=(runuser -u "$account" -- "${git_read[@]}")
  fi
  if [[ ! -e "$script_dir/../.git" ]] ||
     ! "${git_read[@]}" cat-file blob HEAD:scripts/billing-vpn.py >"$work/helper"; then
    echo "File $helper tidak ditemukan di folder maupun commit Git lokal. Perbarui dari repo billing-rtrw yang lengkap lalu ulangi." >&2
    exit 1
  fi
  helper="$work/helper"
  echo 'billing-vpn.py tidak ada di folder. Memakai salinan dari commit Git lokal (HEAD).'
fi
if [[ ! -f "$helper" || ! -s "$helper" || -L "$helper" ]]; then
  echo 'File billing-vpn.py tidak valid. Periksa isi folder scripts.' >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive
apt-get install -y --no-install-recommends python3 iproute2 wireguard-tools iptables sudo
/usr/bin/python3 -I -c 'import sys; compile(open(sys.argv[1], "rb").read(), "billing-vpn.py", "exec")' "$helper"
install -d -m 700 -o root -g root /etc/billing-vpn
install -o root -g root -m 755 "$helper" /usr/local/sbin/billing-vpn
if [[ "$account" != root ]]; then
  temp="$work/sudoers"
  printf '%s ALL=(root) NOPASSWD: /usr/local/sbin/billing-vpn ""\n' "$account" > "$temp"
  visudo -cf "$temp"
  install -m 440 "$temp" /etc/sudoers.d/billing-vpn
fi
cat >/etc/systemd/system/billing-vpn.service <<'UNIT'
[Unit]
Description=Billing VPN restore enabled tunnels
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/billing-vpn --boot
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/billing-ike.service <<'UNIT'
[Unit]
Description=Billing IPsec transport for L2TP
After=network.target
[Service]
Type=simple
BindReadOnlyPaths=/etc/billing-vpn/ipsec.secrets:/etc/ipsec.secrets
BindReadOnlyPaths=/etc/billing-vpn/ipsec.conf:/etc/ipsec.conf
ExecStart=/usr/lib/ipsec/starter --daemon charon --nofork
Restart=on-failure
UNIT
cat >/etc/systemd/system/billing-l2tp.service <<'UNIT'
[Unit]
Description=Billing L2TP inside IPsec
After=billing-ike.service
Requires=billing-ike.service
[Service]
Type=simple
RuntimeDirectory=billing-l2tp
BindReadOnlyPaths=/etc/billing-vpn/chap-secrets:/etc/ppp/chap-secrets
ExecStart=/usr/sbin/xl2tpd -D -c /etc/billing-vpn/xl2tpd.conf -p /run/billing-l2tp/daemon.pid -C /run/billing-l2tp/control
Restart=on-failure
UNIT
systemctl daemon-reload
systemctl enable billing-vpn.service
echo 'Pengelola VPN siap. L2TP/IPsec akan dipasang otomatis saat diaktifkan.'
