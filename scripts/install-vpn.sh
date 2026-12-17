#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $(id -u) == 0 ]] || { echo 'Jalankan dengan sudo bash scripts/install-vpn.sh'; exit 1; }
account=${1:-${SUDO_USER:-root}}
[[ "$account" =~ ^[a-z_][a-z0-9_-]*$ ]] && id "$account" >/dev/null || exit 1
export DEBIAN_FRONTEND=noninteractive
apt-get install -y --no-install-recommends python3 iproute2 wireguard-tools iptables sudo
install -d -m 700 -o root -g root /etc/billing-vpn
install -o root -g root -m 755 billing-vpn.py /usr/local/sbin/billing-vpn
if [[ "$account" != root ]]; then
  temp=$(mktemp)
  trap 'rm -f "$temp"' EXIT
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
