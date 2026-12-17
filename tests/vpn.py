import base64
import importlib.util
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('controller','scripts/billing-vpn.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
calls=[]

def fake(*args,**opts):
    calls.append(args)
    if args[:2]==('wg','genkey'):return 'private-test'
    if args[:2]==('wg','pubkey'):return 'public-test'
    if args[:2]==('wg','show'):return 'secret\tpublic-test\t51820\toff'
    if args[0]=='ip':return '[]'
    if args[0]=='iptables' and '-C' in args:return None
    return ''

with tempfile.TemporaryDirectory() as temp, patch.object(v,'run',fake), patch.object(v,'packages'), patch.object(v.time,'sleep'):
    v.ROOT=Path(temp)
    for kind in ['wg','l2tp']:
        def call(action,**args):return v.handle(dict(kind=kind,action=action,**args))
        prefix=v.defaults(kind)['prefix']
        params=dict(enabled=True,endpoint='vpn.example.org',prefix=prefix,publicPort=51999,port=51820,keepalive=25)
        for field,value in [('endpoint','ip;command'),('prefix','8.8.8')]:
            try:call('configure',**{**params,field:value})
            except ValueError:pass
            else:raise AssertionError(field)
        call('configure',**params)
        key=base64.b64encode(bytes(range(32))).decode()
        res=call('add',name='Cabang',key=key)
        p=res['peers'][0]
        assert p['ip']==prefix+'.2'
        assert not any(x in json.dumps(res) for x in ['private-test','password','psk'])
        if kind=='wg':
            assert key in (v.ROOT/'wg.conf').read_text()
            assert '0.0.0.0/0' not in (v.ROOT/'wg.conf').read_text()
        else:
            assert 'require-mschap-v2' in (v.ROOT/'ppp-options').read_text()
            assert any('1701' in a and 'none' in a and 'DROP' in a for a in calls)
            assert call('script',id=p['id'])['password'] in (v.ROOT/'chap-secrets').read_text()
        call('toggle',id=p['id'])
        assert p['ip'] not in (v.ROOT/('wg.conf' if kind=='wg' else 'chap-secrets')).read_text()
        assert call('delete',id=p['id'])['peers']==[]
        assert not call('configure',enabled=False)['enabled']
    assert not any('wg0' in a or 'flush' in a for a in calls)
    print('PASS VPN controller simulated WireGuard and L2TP lifecycle and redaction')
