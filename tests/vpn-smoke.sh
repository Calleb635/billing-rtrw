#!/usr/bin/env bash
# Disposable GitHub-hosted VMs only. No external VPN traffic.
set -euo pipefail
[[ -f /etc/runner-environment || -d /home/runner/work/_temp ]] || exit 1
trap 'journalctl -u billing-ike -u billing-l2tp --no-pager -n 12' ERR
repo=$(pwd)
fixture=$(mktemp -d)
mkdir -p "$fixture/scripts"
cp scripts/install-vpn.sh "$fixture/scripts/"
if bash "$fixture/scripts/install-vpn.sh" root >"$fixture/error" 2>&1; then exit 1; fi
grep -q 'tidak ditemukan' "$fixture/error"
git init -q "$fixture"
cp scripts/billing-vpn.py "$fixture/scripts/"
git -C "$fixture" add scripts
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid commit -qm fixture
mv "$fixture/scripts/billing-vpn.py" "$fixture/expected"
chown -R runner:runner "$fixture"
(cd / && bash "$fixture/scripts/install-vpn.sh" runner)
cmp "$fixture/expected" /usr/local/sbin/billing-vpn
echo PASS VPN missing file recovery from local Git
(cd / && bash "$repo/scripts/install-vpn.sh" runner)
cmp "$repo/scripts/billing-vpn.py" /usr/local/sbin/billing-vpn
echo PASS VPN ordinary install from another directory
python3 -I -c "import runpy; runpy.run_path('scripts/billing-vpn.py')['packages']()"
ip netns add lab
ip netns add site
for unit in billing-ike billing-l2tp; do
  mkdir -p "/run/systemd/system/$unit.service.d"
  printf '[Service]\nNetworkNamespacePath=/run/netns/lab\n' >"/run/systemd/system/$unit.service.d/netns.conf"
done
systemctl daemon-reload
ip netns add edge
ip link add name lab0 netns lab type veth peer name lan0 netns edge
ip link add name site0 netns site type veth peer name wan0 netns edge
ip -n lab addr add 192.0.2.1/24 dev lab0
ip -n edge addr add 192.0.2.254/24 dev lan0
ip -n edge addr add 198.51.100.1/24 dev wan0
ip -n site addr add 198.51.100.2/24 dev site0
ip -n edge link set lan0 up
ip -n edge link set wan0 up
ip -n lab link set lab0 up
ip -n site link set site0 up
ip -n lab link set lo up
ip -n site link set lo up
ip -n lab route add default via 192.0.2.254
ip netns exec edge sysctl -qw net.ipv4.ip_forward=1
for port in 500 4500 51999; do
  dest=$port
  if [[ "$port" == 51999 ]]; then dest=51820; fi
  ip netns exec edge iptables -t nat -A PREROUTING -i wan0 -d 198.51.100.1 -p udp --dport "$port" -j DNAT --to-destination "192.0.2.1:$dest"
done
vpn(){
  echo "$1" | ip netns exec lab /usr/local/sbin/billing-vpn | python3 -c 'import sys,json;x=json.load(sys.stdin);assert not x.get("error"),x.get("error");print(x.get("public","OK"))'
}
status(){
  echo "{\"action\":\"status\",\"kind\":\"$1\"}" | ip netns exec lab runuser -u runner -- sudo -n /usr/local/sbin/billing-vpn | python3 -c 'import json,sys;s=json.load(sys.stdin);assert s["running"];p=s["peers"][0];assert p.get("online") and p.get("rx") and p.get("tx"),p.keys()'
}
wgpub=$(vpn '{"kind":"wg","action":"configure","enabled":true,"endpoint":"198.51.100.1","port":51820,"publicPort":51999,"keepalive":25,"prefix":"10.99.0"}')
ip -n site link add test type wireguard
ip netns exec site wg set test private-key <(wg genkey) peer "$wgpub" allowed-ips 10.99.0.1/32 endpoint 198.51.100.1:51999
ip -n site addr add 10.99.0.2/24 dev test
ip -n site link set test up
key=$(ip netns exec site wg show test public-key)
vpn "{\"kind\":\"wg\",\"action\":\"add\",\"name\":\"Test\",\"key\":\"$key\"}"
ip netns exec site ping -c 3 -W 2 10.99.0.1
status wg
ip -n lab link del wg-billing
ip netns exec lab /usr/local/sbin/billing-vpn --boot
ip netns exec site wg set test peer "$wgpub" remove
ip netns exec site wg set test peer "$wgpub" allowed-ips 10.99.0.1/32 endpoint 198.51.100.1:51999
ip netns exec site ping -c 3 -W 2 10.99.0.1
status wg
echo PASS WireGuard restore and counters
vpn '{"kind":"wg","action":"configure","enabled":false}'
vpn '{"kind":"l2tp","action":"configure","enabled":true,"endpoint":"198.51.100.1","prefix":"10.99.1"}'
vpn '{"kind":"l2tp","action":"add","name":"L2TP"}'
ip netns exec lab ss -ulnp | grep -E ':(500|4500|1701) '
for port in 500 4500 1701; do ip netns exec lab ss -uln | grep ":$port "; done
ip netns exec lab iptables -S INPUT | grep '1701.*DROP'
ip netns exec lab ipsec statusall | grep 'billing:'
# Second IPsec stack with private /run, secrets and a separate network.
modprobe ppp_generic
modprobe ppp_async
modprobe pppol2tp || true
ip netns exec site unshare --mount --propagation private bash -eu <<'SITE' &
umask 077
mount -t tmpfs tmpfs /run
mkdir /run/xl2tpd
mount --bind /etc/billing-vpn/ipsec.secrets /etc/ipsec.secrets
cat >/run/client.conf <<'CONF'
conn client
    keyexchange=ikev1
    type=transport
    authby=secret
    forceencaps=yes
    left=198.51.100.2
    leftprotoport=17/1701
    right=198.51.100.1
    rightid=%any
    rightprotoport=17/1701
    auto=add
CONF
mount --bind /run/client.conf /etc/ipsec.conf
/usr/lib/ipsec/starter --daemon charon --nofork >/run/ike-log 2>&1 &
ike=$!
trap 'kill "$ike" || true' EXIT
sleep 2
timeout 20 ipsec up client
read -r username server password remote </etc/billing-vpn/chap-secrets
cat >/run/ppp-options <<PPP
noauth
name $username
password $password
noipdefault
nodefaultroute
noccp
mtu 1400
mru 1400
logfile /run/ppp-log
PPP
cat >/run/client-l2tp.conf <<CONF
[global]
port = 1701
[lac test]
lns = 198.51.100.1
autodial = yes
pppoptfile = /run/ppp-options
CONF
/usr/sbin/xl2tpd -D -c /run/client-l2tp.conf >/run/l2tp-log 2>&1 &
lac=$!
trap 'kill "$lac" "$ike" || true' EXIT
for count in {1..15}; do
  if ip -4 address | grep -q '10.99.1.2 peer 10.99.1.1'; then
    ping -c 2 -W 2 10.99.1.1
    sleep 6
    echo PASS L2TP IPsec PPP
    exit 0
  fi
  sleep 1
done
tail -10 /run/l2tp-log
grep -E 'CHAP|terminated|LCP|[Ff]ail|error' /run/ppp-log || true
exit 1
SITE
sitepid=$!
for i in {1..28}; do
  if ip -n lab -4 addr show | grep -q '10.99.1.1 peer 10.99.1.2'; then break; fi
  sleep 1
done
sleep 2
ip -n lab -j -s addr show | python3 -c 'import json,sys;print([(v["ifname"],v["addr_info"]) for v in json.load(sys.stdin) if v["ifname"].startswith("ppp")])'
status l2tp
wait "$sitepid"
echo PASS L2TP counters behind DST-NAT
vpn '{"kind":"l2tp","action":"configure","enabled":false}'
echo PASS L2TP services
