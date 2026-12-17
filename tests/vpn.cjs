const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const vpn=require('../services/vpnService');
const db=require('../config/database');
module.exports=async(page,api)=>{
  execFileSync('bash',['-n','scripts/install-vpn.sh']);
  execFileSync('python3',['tests/vpn.py'],{stdio:'inherit'});
  const endpoint='/admin/settings/vpn';
  const url='**'+endpoint;
  await page.route(url,r=>r.continue());
  await page.route('**/js/admin-vpn.js*',r=>r.continue());
  const real=vpn.control;
  const sample={enabled:true,running:true,server:'10.99.0.1',prefix:'10.99.0',endpoint:'vpn.example.org',
    public:'TEST',port:51820,publicPort:51999,keepalive:25,peers:[]};
  const ip='10.99.0.2';
  vpn.control=async data=>{
    if(data.action==='script')return {password:'fixture',psk:'fixture'};
    if(data.action==='add')sample.peers.push({id:'fixture',name:data.name,ip,enabled:true,online:true});
    return structuredClone(sample);
  };
  try{
    await page.reload();
    assert.equal((await api.post(endpoint,{data:{kind:'wg',action:'status'}})).status(),403);
    const panel=page.locator('#vpn-panel');
    assert(await panel.evaluate(el=>!!(el.compareDocumentPosition(document.querySelector('#multi_router_mode_select'))&4)));
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    async function click(selector){
      const pending=page.waitForResponse(r=>r.url().endsWith(endpoint));
      await panel.locator(selector).first().click();
      const res=await pending;
      assert.equal(res.status(),200,(await res.text()).slice(0,90));
      await page.waitForSelector('#vpn-panel:not([aria-busy])');
      return res.json();
    }
    await click('[data-kind=wg]');
    await page.locator('#vpn-name').fill('Cabang');
    await click('[data-do=save]');
    const script=await click('[data-do=script]');
    assert.match(script.script,/endpoint-port=51999 allowed-address=10.99.0.1\/32/);
    await panel.locator('[data-do=connect]').click();
    await page.locator('#vpn-user').fill('fixture');
    await page.locator('#vpn-pass').fill('test');
    await page.locator('#vpn-radius').check();
    await click('[data-do=link]');
    assert.equal(db.prepare('SELECT count(*) n FROM routers WHERE host=?').get(ip).n,1);
    assert.equal(db.prepare('SELECT count(*) n FROM radius_nas WHERE nasname=?').get(ip).n,1);
    assert.match((await click('[data-do=nas]')).radius,/src-address=10.99.0.2/);
    await click('[data-kind=l2tp]');
    const l=await click('[data-do=script]');
    assert.match(l.script,/use-ipsec=yes.*add-default-route=no/);
    await page.locator('#vpn-guide summary').click();
    await page.locator('#vpn-lan').fill('192.0.2.10');
    await page.locator('#vpn-wan').fill('ether1');
    await panel.locator('[data-do=nat]').click();
    const nat=await page.locator('#vpn-output').inputValue();
    assert.match(nat,/dst-port=500 /);
    assert.match(nat,/dst-port=4500 /);
    assert(!nat.includes('1701'));
    console.log('PASS VPN settings, CSRF, simulated sites, router and NAS, ROS7 and DST-NAT');
  }finally{
    vpn.control=real;
    db.prepare("DELETE FROM routers WHERE host=? AND description='VPN wg fixture'").run(ip);
    db.prepare("DELETE FROM radius_nas WHERE nasname=? AND description='VPN wg fixture'").run(ip);
    await page.unroute(url);
  }
};
