#!/usr/bin/env bash
# Disposable GitHub-hosted VMs only. No external VPN traffic.
set -euo pipefail
[[ -f /etc/runner-environment || -d /home/runner/work/_temp ]] || exit 1
trap 'journalctl -u billing-ike -u billing-l2tp --no-pager -n 12' ERR
bash scripts/install-vpn.sh runner
python3 -I -c "import runpy; runpy.run_path('scripts/billing-vpn.py')['packages']()"
ip netns add lab
ip netns add site
for unit in billing-ike billing-l2tp; do
  mkdir -p "/run/systemd/system/$unit.service.d"
  printf '[Service]\nNetworkNamespacePath=/run/netns/lab\n' >"/run/systemd/system/$unit.service.d/netns.conf"
done
systemctl daemon-reload
ip link add name lab0 type veth peer name site0
ip link set lab0 netns lab
ip link set site0 netns site
ip -n lab addr add 192.0.2.1/24 dev lab0
ip -n site addr add 192.0.2.2/24 dev site0
ip -n lab link set lab0 up
ip -n site link set site0 up
ip -n lab link set lo up
ip -n site link set lo up
ip -n lab route add default via 192.0.2.2
vpn(){
  echo "$1" | ip netns exec lab /usr/local/sbin/billing-vpn | python3 -c 'import sys,json;x=json.load(sys.stdin);assert not x.get("error"),x.get("error");print(x.get("public","OK"))'
}
wgpub=$(vpn '{"kind":"wg","action":"configure","enabled":true,"endpoint":"192.0.2.1","port":51820,"publicPort":51820,"keepalive":25,"prefix":"10.99.0"}')
ip -n site link add test type wireguard
ip netns exec site wg set test private-key <(wg genkey) peer "$wgpub" allowed-ips 10.99.0.1/32 endpoint 192.0.2.1:51820
ip -n site addr add 10.99.0.2/24 dev test
ip -n site link set test up
key=$(ip netns exec site wg show test public-key)
vpn "{\"kind\":\"wg\",\"action\":\"add\",\"name\":\"Test\",\"key\":\"$key\"}"
ip netns exec site ping -c 3 -W 2 10.99.0.1
echo PASS WireGuard
vpn '{"kind":"wg","action":"configure","enabled":false}'
vpn '{"kind":"l2tp","action":"configure","enabled":true,"endpoint":"192.0.2.1","prefix":"10.99.1"}'
vpn '{"kind":"l2tp","action":"add","name":"L2TP"}'
ip netns exec lab ss -ulnp | grep -E ':(500|4500|1701) '
for port in 500 4500 1701; do ip netns exec lab ss -uln | grep ":$port "; done
ip netns exec lab iptables -S INPUT | grep '1701.*DROP'
ip netns exec lab ipsec statusall | grep 'billing:'
vpn '{"kind":"l2tp","action":"configure","enabled":false}'
echo PASS L2TP services
