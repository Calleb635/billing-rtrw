#!/usr/bin/python3 -I
"""Narrow, root-owned VPN controller. Only JSON on stdin, no shell commands."""
import base64
import copy
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

ROOT = Path('/etc/billing-vpn')
WG = 'wg-billing'
UNITS = ['strongswan-starter', 'strongswan', 'xl2tpd']
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'DEBIAN_FRONTEND': 'noninteractive',
       'NEEDRESTART_MODE': 'l', 'LC_ALL': 'C'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(*args, data='', allow=False):
    p = subprocess.run(args, input=data, capture_output=True, text=True, env=ENV,
                       timeout=300 if args[0] == 'apt-get' else 20)
    if p.returncode and not allow:
        raise ValueError('Gagal menjalankan '+args[0]+'. Periksa paket, port dan jurnal billing-vpn di Ubuntu.')
    return p.stdout.strip() if not p.returncode else None


def write(name, text):
    tmp = ROOT / (name+'.new')
    tmp.write_text(text)
    tmp.chmod(0o600)
    tmp.replace(ROOT / name)


def active(unit):
    return run('systemctl', 'is-active', '--quiet', unit, allow=True) is not None


def address(s, host=1):
    return s['prefix']+'.'+str(host)


def defaults(kind):
    return dict(enabled=False, endpoint='', prefix='10.99.0' if kind=='wg' else '10.99.1',
                publicPort=51820, port=51820, keepalive=25, peers=[])


def number(value, low, high):
    require(type(value) is int and low <= value <= high, 'Angka di luar batas.')
    return value


def change(s, kind, req):
    action = req['action']
    if action == 'configure':
        enabled = req['enabled']
        require(type(enabled) is bool, 'Status tidak valid.')
        if not enabled:
            s['enabled'] = False
            return
        host = req['endpoint'].strip()
        require(len(host)<=253 and all(re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?', x)
                                        for x in host.split('.')), 'Masukkan IP publik atau domain tanpa port.')
        if re.fullmatch(r'[0-9.]+',host):
            ipaddress.IPv4Address(host)
        prefix = req['prefix']
        net = ipaddress.IPv4Network(prefix+'.0/24')
        require(any(net.subnet_of(ipaddress.ip_network(c)) for c in
                    ['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16']), 'Gunakan subnet privat /24.')
        require(prefix==s['prefix'] or not (s['peers'] or s['enabled']), 'Nonaktifkan VPN dan hapus site sebelum mengganti subnet.')
        s.update(enabled=True, endpoint=host, prefix=prefix)
        if kind=='wg':
            for k in ['port','publicPort']:
                s[k]=number(req[k],1024,65535)
                require(s[k] not in [1701,1812,1813,4500], 'Port dicadangkan untuk RADIUS atau IPsec.')
            s['keepalive']=number(req['keepalive'],0,65535)
            if 'private' not in s:
                s['private']=run('wg','genkey')
                s['public']=run('wg','pubkey',data=s['private']+'\n')
        elif 'psk' not in s:
            s['psk']=secrets.token_hex(32)
        return
    peers=s['peers']
    if action=='add':
        require(s['enabled'], 'Aktifkan server terlebih dahulu.')
        used={p['ip'] for p in peers}
        ip=next((address(s,i) for i in range(2,255) if address(s,i) not in used),None)
        require(ip, 'Subnet penuh.')
        peer=dict(id=secrets.token_hex(8),ip=ip,enabled=True)
        if kind=='l2tp':
            peer['password']=secrets.token_hex(20)
        peers.append(peer)
    else:
        peer=next((p for p in peers if p['id']==req['id']),None)
        require(peer, 'Site tidak ditemukan.')
    if action in ('add','edit'):
        name=req['name'].strip()
        require(0<len(name)<=64 and name.isprintable(), 'Nama site tidak valid.')
        peer['name']=name
        if kind=='wg':
            key=req['key'].strip()
            raw=base64.b64decode(key,validate=True)
            require(len(raw)==32 and any(raw) and base64.b64encode(raw).decode()==key
                    and key!=s.get('public') and not any(p!=peer and p.get('key')==key for p in peers),
                    'Public key tidak valid atau sudah digunakan.')
            peer['key']=key
    elif action=='toggle':
        peer['enabled']=not peer['enabled']
    elif action=='delete':
        peers.remove(peer)
    else:
        raise ValueError('Operasi tidak dikenal.')


def guard(s, kind, on):
    # Only these tagged rules are managed. Never flush or change global policy.
    rules=[['FORWARD','-s',s['prefix']+'.0/24']]
    if kind=='l2tp':
        rules.append(['INPUT','-p','udp','--dport','1701','-m','policy','--dir','in','--pol','none'])
    for rule in rules:
        args=rule+['-m','comment','--comment','billing-vpn-'+kind,'-j','DROP']
        exists=run('iptables','-w','5','-C',*args,allow=True) is not None
        if exists!=on:
            run('iptables','-w','5','-I' if on else '-D',*args)


def owned():
    links=json.loads(run('ip','-j','-d','link','show','dev',WG,allow=True) or '[]')
    require(not links or links[0].get('ifalias')=='billing-vpn-managed','Interface wg-billing sudah digunakan pihak lain.')
    return bool(links)


def wireguard(s):
    exists=owned()
    if not s['enabled']:
        if exists:
            run('ip','link','del',WG)
        guard(s,'wg',False)
        return
    guard(s,'wg',True)
    if not exists:
        run('ip','link','add',WG,'type','wireguard')
        run('ip','link','set','dev',WG,'alias','billing-vpn-managed')
    config='[Interface]\nPrivateKey = '+s['private']+'\nListenPort = '+str(s['port'])+'\n'
    for p in s['peers']:
        if p['enabled']:
            config+='\n[Peer]\nPublicKey = '+p['key']+'\nAllowedIPs = '+p['ip']+'/32\n'
    write('wg.conf',config)
    run('wg','syncconf',WG,str(ROOT/'wg.conf'))
    run('ip','address','replace',address(s)+'/24','dev',WG)
    run('ip','link','set',WG,'up')


def packages():
    require(not any(active(u) or run('systemctl','is-enabled','--quiet',u,allow=True) is not None
                    for u in UNITS), 'Ada IPsec atau xl2tpd lain yang aktif atau autostart. Gunakan WireGuard atau server khusus.')
    if all(Path(p).exists() for p in ['/usr/lib/ipsec/starter','/usr/lib/ipsec/charon','/usr/sbin/xl2tpd','/usr/sbin/pppd']):
        return
    masked=[]
    try:
        for unit in UNITS:
            if not Path('/run/systemd/system/'+unit+'.service').is_symlink():
                run('systemctl','mask','--runtime',unit+'.service')
                masked.append(unit)
        run('apt-get','update')
        run('apt-get','install','-y','--no-install-recommends','strongswan-starter','strongswan-charon','xl2tpd','ppp')
        run('systemctl','disable','strongswan-starter.service','xl2tpd.service')
    finally:
        for unit in masked:
            run('systemctl','unmask','--runtime',unit+'.service')


def l2tp(s):
    if not s['enabled']:
        run('systemctl','stop','billing-l2tp','billing-ike')
        guard(s,'l2tp',False)
        return
    packages()
    if not Path('/dev/ppp').exists():
        run('modprobe','ppp_generic')
    guard(s,'l2tp',True)
    write('ipsec.conf','''config setup
    uniqueids=no
conn billing
    keyexchange=ikev1
    type=transport
    authby=secret
    forceencaps=yes
    left=%defaultroute
    leftprotoport=17/1701
    right=%any
    rightprotoport=17/%any
    dpdaction=clear
    dpddelay=30s
    auto=add
''')
    write('ipsec.secrets',': PSK "'+s['psk']+'"\n')
    write('xl2tpd.conf','''[global]
port = 1701
[lns default]
assign ip = no
local ip = '''+address(s)+'''
require authentication = yes
refuse pap = yes
name = billing-vpn
pppoptfile = /etc/billing-vpn/ppp-options
length bit = yes
''')
    write('ppp-options','''name billing-vpn
auth
require-mschap-v2
noipdefault
nodefaultroute
noccp
mtu 1400
mru 1400
lcp-echo-interval 30
lcp-echo-failure 4
''')
    write('chap-secrets',''.join('site'+p['id']+' billing-vpn '+p['password']+' '+p['ip']+'\n'
                                for p in s['peers'] if p['enabled']))
    run('systemctl','start','billing-ike')
    run('systemctl','restart','billing-l2tp')
    time.sleep(1)
    require(active('billing-ike') and active('billing-l2tp'), 'L2TP/IPsec gagal aktif. Cek jurnal billing-ike dan billing-l2tp.')


def inspect(s,kind):
    data={k:v for k,v in s.items() if k not in ('private','psk','peers')}
    data.update(peers=[],running=False,server=address(s))
    live={}
    if s['enabled'] and kind=='wg':
        dump=run('wg','show',WG,'dump',allow=True)
        data['running']=bool(dump and dump.split('\t')[1]==s['public'])
        for row in (dump or '').splitlines()[1:]:
            key,_,_,_,ts,rx,tx,_=row.split('\t')
            live[key]=dict(last=int(ts),online=int(ts)>0 and time.time()-int(ts)<180,rx=int(rx),tx=int(tx))
    elif s['enabled']:
        data['running']=active('billing-ike') and active('billing-l2tp')
        for link in json.loads(run('ip','-j','-s','address','show')):
            for addr in link.get('addr_info',[]):
                remote=addr.get('peer') or addr.get('address')
                if addr.get('local')==address(s) and remote and link['ifname'].startswith('ppp'):
                    stats=link.get('stats64',link.get('stats',{}))
                    live[remote.split('/')[0]]=dict(online=True,rx=stats.get('rx',{}).get('bytes',0),
                                                           tx=stats.get('tx',{}).get('bytes',0))
    for peer in s['peers']:
        item={k:v for k,v in peer.items() if k!='password'}
        if peer['enabled'] and data['running']:
            item.update(live.get(peer.get('key',peer['ip']),{}))
        data['peers'].append(item)
    return data


def apply(s,kind):
    (wireguard if kind=='wg' else l2tp)(s)


def check_network(s,kind):
    network=ipaddress.ip_network(s['prefix']+'.0/24')
    for r in json.loads(run('ip','-j','-4','route','show','table','all')):
        dest=r.get('dst','default')
        if dest=='default' or (kind=='wg' and r.get('dev')==WG):
            continue
        if ipaddress.ip_network(dest,strict=False).overlaps(network):
            raise ValueError('Subnet bentrok dengan rute Ubuntu. Pilih tiga oktet lain.')


def handle(req):
    kind=req['kind']
    require(kind in ('wg','l2tp'),'Jenis VPN salah.')
    path=ROOT/(kind+'.json')
    old=json.loads(path.read_text()) if path.exists() else defaults(kind)
    if req['action']=='status':
        return inspect(old,kind)
    if req['action']=='script':
        peer=next((p for p in old['peers'] if p['id']==req['id']),None)
        require(peer and peer['enabled'] and old['enabled'],'Site tidak aktif.')
        if kind=='l2tp':
            return dict(psk=old['psk'],password=peer['password'])
        return {}
    s=copy.deepcopy(old)
    change(s,kind,req)
    if s['enabled'] and not old['enabled']:
        other=ROOT/('wg.json' if kind=='l2tp' else 'l2tp.json')
        require(not other.exists() or json.loads(other.read_text())['prefix']!=s['prefix'],'Subnet VPN sudah digunakan.')
        check_network(s,kind)
    if s['enabled'] or old['enabled']:
        try:
            apply(s,kind)
            write(path.name,json.dumps(s))
        except Exception:
            apply(old,kind)
            raise
    else:
        write(path.name,json.dumps(s))
    return inspect(s,kind)


def main():
    os.umask(0o077)
    os.chdir('/')
    with (ROOT/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if sys.argv[1:]==['--boot']:
            failed=False
            for kind in ['wg','l2tp']:
                path=ROOT/(kind+'.json')
                if path.exists():
                    s=json.loads(path.read_text())
                    if s['enabled']:
                        try:
                            check_network(s,kind)
                            apply(s,kind)
                        except Exception:
                            print('Gagal memulihkan '+kind,file=sys.stderr)
                            failed=True
            return int(failed)
        try:
            print(json.dumps(handle(json.loads(sys.stdin.buffer.read(8192)))))
        except ValueError as error:
            print(json.dumps(dict(error=str(error)[:180])))
        except Exception:
            print(json.dumps(dict(error='Pengelola VPN gagal. Periksa instalasi dan parameter.')))
    return 0


if __name__=='__main__':
    sys.exit(main())
