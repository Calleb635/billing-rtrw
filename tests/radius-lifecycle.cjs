// Execute only inside the CI network namespace with a disposable checkout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dgram = require('node:dgram');
const express = require('express');
const root = path.resolve(__dirname, '..');
assert.equal(process.cwd(), root);
assert.equal(process.env.RESTORE_FIXTURE, root);
assert(!fs.existsSync('database/billing.db') && !fs.existsSync('backups'));
const db = require('../config/database');
const radius = require('../services/radiusServerService');
const { saveSettings } = require('../config/settingsManager');
const routerOS = require('../services/mikrotikService');
routerOS.getAllActiveSessionsMap = async () => new Map();

routerOS.getAllRouters = () => [];
async function bind(port) {
  const socket = dgram.createSocket('udp4');
  try {
    socket.bind(port,'127.0.0.1');
    await require('node:events').once(socket,'listening');
    return socket;
  } catch (e) {
    socket.close();
    throw e;
  }
}
async function test() {
  const session = {isAdmin:true};
  const app = express();
  app.set('view engine','ejs');
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next) => {
    req.session = session;
    Object.assign(res.locals, {lang:'id', availableLangs:['id','en'], tz:'Asia/Jakarta', t:(key,fallback)=>fallback||key});
    next();
  });
  app.use('/admin',require('../routes/adminPortal'));
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  async function page() {
    const res = await fetch(url + '/admin/radius-settings',{redirect:'manual'});
    const body = await res.text();
    assert.equal(res.status,200,body.slice(0,300));
    return body;
  }
  async function post(route, data={}) {
    const res = await fetch(url + '/admin/' + route, {method:'POST',body:new URLSearchParams(data),redirect:'manual'});
    assert.equal(res.status,302);
    return session._msg;
  }
  const settings = {radius_enabled:'1',radius_auth_port:'1812',radius_acct_port:'1813',radius_secret:'fixture-only-secret',radius_isolir_action:'reject'};
  assert.match(await page(),/Pilih Aktif di pengaturan/);
  assert.equal((await post('radius/restart')).type,'danger');
  assert.equal((await post('radius-settings',settings)).type,'success');
  assert.equal(radius.getStatus().running,true);
  assert.match(await page(),/> Running/);
  await require('./radius-replies.cjs')({db,radius,settings,bind,page});
  // Exercise the real UDP listener and SQLite path, without a physical NAS.
  const client = await bind(0);
  async function accounting(status) {
    const attr = (type, data) => Buffer.concat([Buffer.from([type, data.length+2]), Buffer.from(data)]);
    const packet = Buffer.concat([Buffer.alloc(20), attr(1,'uji-udp'), attr(44,'acct-test'),
      attr(40,[0,0,0,status]), attr(8,[10,100,5,1]),attr(42,[0,0,8,0]),attr(43,[0,16,0,0]),attr(53,[0,0,0,1])]);
    packet[0]=4;
    packet[1]=status;
    packet.writeUInt16BE(packet.length,2);
    require('node:crypto').createHash('md5').update(packet).update(settings.radius_secret).digest().copy(packet,4);
    const reply = require('node:events').once(client,'message',{signal:AbortSignal.timeout(3000)});
    client.send(packet,1813,'127.0.0.1');
    assert.equal((await reply)[0][0],5);
  }
  await accounting(1);
  assert.match(await page(),/10\.100\.5\.1/);
  await accounting(3);
  assert.match(await page(),/title="Accounting">2\.00 KB<\/td>\s*<td title="Accounting">4\.00 GB/);
  assert.equal(radius.getOnlineSessions().length,1);
  await accounting(2);
  assert.equal(radius.getOnlineSessions().length,0);
  client.close();
  const savedRouters = routerOS.getAllRouters;
  const read = routerOS.readRadiusPppActive;
  routerOS.getAllRouters = () => [
    {id:10,host:'192.0.2.1',is_active:1},
    {id:11,host:'192.0.2.2',is_active:1},
    {id:12,host:'192.0.2.3',is_active:0}
  ];
  let calls=0,closed=0;
  const live={name:'uji-radius',service:'pppoe',radius:'true',address:'10.20.1.5',uptime:'2d3h', 'caller-id':'AA:BB:CC:DD:EE:FF'};
  routerOS.readRadiusPppActive = id=>read(id,async routerId=>({api:{
    async send(words){
      if(words[0]==='/interface/print'){
        assert(words.includes('?type=pppoe-in'));
        return [{name:'<pppoe-uji-radius>',type:'pppoe-in','rx-byte':routerId===10?'5242880':'65','tx-byte':routerId===10?'9437184':'0'}];
      }
      calls++;
      assert.equal(words[0],'/ppp/active/print');
      assert(words[1].includes('radius'));
      if(routerId===11) return [{...live,radius:true,address:'10.20.2.5'}];
      return [live,{...live,name:'uji-lokal',radius:'false'},{...live,name:'uji-vpn',service:'l2tp'}];
    },close(){closed++}
  }}));
  let html=await page();
  assert.match(html,/10\.20\.1\.5/);
  assert.match(html,/10\.20\.2\.5/);
  assert.match(html,/2d3h/);
  assert.doesNotMatch(html,/uji-lokal|uji-vpn/);
  assert.match(html,/title="MikroTik">5\.00 MB<\/td>\s*<td title="MikroTik">9\.00 MB/);
  assert.match(html,/title="MikroTik">65 B<\/td>\s*<td title="MikroTik">0 B/);
  assert.equal(calls,2);
  assert.equal(closed,2);
  assert.equal(radius.getOnlineSessions().length,0);
  db.prepare("INSERT INTO radius_accounting(username,session_id,nas_ip,status_type,calling_station_id) VALUES ('uji-radius','s1','192.0.2.1',3,'aa-bb-cc-dd-ee-ff')").run();
  const merged=await radius.getOnlineSessionsWithAddresses();
  assert.equal(merged.length,2);
  assert.equal(merged[0].session_id,'s1');
  assert.equal(merged[0].framed_ip,live.address);
  assert(merged[1].router_only);
  assert.equal(merged[0].uploadBytes,5242880);
  assert.equal(merged[1].downloadBytes,0);
  const originalRead=routerOS.readRadiusPppActive;
  routerOS.readRadiusPppActive=id=>read(id,async()=>({api:{
    async send(words){
      if(words[0]==='/interface/print')throw Error('stats unavailable');
      return [{...live,'bytes-in':'100'}];
    },close(){}
  }}));
  db.prepare("UPDATE radius_accounting SET output_octets=8192 WHERE session_id='s1'").run();
  assert.match(await page(),/title="MikroTik">100 B<\/td>\s*<td title="Accounting">8\.00 KB/);
  routerOS.readRadiusPppActive=originalRead;
  db.prepare("UPDATE radius_accounting SET updated_at=datetime(NOW_LOCAL(),'-2 days')").run();
  assert.equal((await radius.getOnlineSessionsWithAddresses()).length,2);
  db.prepare("UPDATE radius_accounting SET updated_at=NOW_LOCAL()").run();
  routerOS.readRadiusPppActive=async()=>{throw Error('simulated')};
  const warnings=[];
  assert.equal((await radius.getOnlineSessionsWithAddresses(warnings)).length,1);
  assert.equal(warnings.length,1);
  routerOS.getAllRouters=savedRouters;
  routerOS.readRadiusPppActive=read;
  db.prepare('DELETE FROM radius_accounting').run();
  for(const port of [1812,1813]) await assert.rejects(bind(port),{code:'EADDRINUSE'});
  for(let i=0;i<5;i++) assert.equal((await post('radius/restart')).type,'success');
  await Promise.all([radius.restart(),radius.restart()]);
  assert.equal((await post('radius-settings',{...settings,radius_acct_port:'1812'})).type,'danger');
  assert.equal(radius.getStatus().running,true);
  await radius.stop();
  for(const port of [1812,1813]){
    const blocker = await bind(port);
    const msg = await post('radius/restart');
    assert.equal(msg.type,'danger');
    assert.match(msg.text,new RegExp('UDP '+port+'.*EADDRINUSE'));
    assert.equal(radius.getStatus().running,false);
    await page();
    assert.match(await page(),/EADDRINUSE/);
    const free = await bind(port===1812 ? 1813 : 1812);
    free.close();
    blocker.close();
    assert.equal((await post('radius/restart')).type,'success');
    assert.equal(radius.getStatus().lastError,'');
    await radius.stop();
  }
  await require('./isolation-leases.cjs')({db,radius,routerOS,settings,post,page,bind});
  const otherAuth = await bind(1812);
  const otherAcct = await bind(1813);
  assert.equal((await post('radius/restart')).type,'danger');
  assert.match(await page(),/Port UDP sedang digunakan/);
  for(const value of [1,true]){
    saveSettings({radius_enabled:value});
    delete require.cache[require.resolve('../config/settingsManager')];
    assert.equal(require('../config/settingsManager').getSetting('radius_enabled'),'1');
  }
  assert.equal((await post('radius-settings',{...settings,radius_auth_port:'2812',radius_acct_port:'2813'})).type,'success');
  for(const port of [2812,2813]) await assert.rejects(bind(port),{code:'EADDRINUSE'});
  assert.equal(otherAuth.address().port,1812);
  assert.equal(otherAcct.address().port,1813);
  otherAuth.close();
  otherAcct.close();
  assert.equal((await post('radius-settings',{...settings,radius_enabled:'0'})).type,'success');
  assert.equal(radius.getStatus().running,false);
  server.close();
  console.log('PASS RADIUS: disabled, HTTP save/restart, repeated restart, port conflict, recovery, custom ports');
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
