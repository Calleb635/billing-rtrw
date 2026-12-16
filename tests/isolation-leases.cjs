'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const crypto=require('node:crypto');

module.exports=async function testIsolation({db,radius,routerOS,settings,post,page,bind}) {
  const start='10.10.99.2',end='10.10.99.3';
  const lease=require('../services/isolationLeases')(db);
  const router={id:15,host:'127.0.0.1',is_active:1};
  const configured=routerOS.getAllRouters, config=routerOS.getRadiusPppAddressConfig;
  routerOS.getAllRouters=()=>[router];
  let active=[{name:'existing',address:start}];
  routerOS.getRadiusPppAddressConfig=async (id,includeActive)=>{
    assert.equal(id,15);
    assert.equal(includeActive,true);
    return {active,profiles:new Map(),pools:new Set()};
  };
  for (const name of ['iso-a','iso-b']) {
    db.prepare("INSERT INTO customers(name,pppoe_username,pppoe_password,status) VALUES (?,?,'fixture','suspended')").run(name,name);
  }
  const options={...settings,radius_isolir_action:'pool',radius_isolir_ip_pool_enabled:'1',
    radius_isolir_ip_pool_start:start,radius_isolir_ip_pool_end:end};
  assert.equal((await post('radius-settings',options)).type,'success');
  const client=await bind(0);
  const attr=(type,data)=>Buffer.concat([Buffer.from([type,data.length+2]),Buffer.from(data)]);
  async function packet(name,status) {
    const authenticator=crypto.randomBytes(16);
    const pad=crypto.createHash('md5').update(settings.radius_secret).update(authenticator).digest();
    const password=Buffer.alloc(16);
    password.write('fixture');
    for (let i=0;i<16;i++) password[i]^=pad[i];
    const attrs=status ? [attr(40,[0,0,0,status]),attr(44,'iso-test-session')] : [attr(2,password),attr(7,[0,0,0,1])];
    const request=Buffer.concat([Buffer.alloc(20),attr(1,name),attr(31,'AA:BB:CC:DD:EE:FF'),...attrs]);
    request[0]=status?4:1;
    request[1]=1;
    request.writeUInt16BE(request.length,2);
    if(status) crypto.createHash('md5').update(request).update(settings.radius_secret).digest().copy(request,4);
    else authenticator.copy(request,4);
    const response=once(client,'message',{signal:AbortSignal.timeout(3000)});
    client.send(request,status?1813:1812,'127.0.0.1');
    const [buf]=await response;
    for(let pos=20;pos<buf.length;pos+=buf[pos+1]){
      assert(buf[pos+1]>=2);
      if(buf[pos]===8)return Array.from(buf.subarray(pos+2,pos+6)).join('.');
    }
    return buf[0];
  }
  try {
    assert.equal(radius.getStatus().isolationUsage.used,1);
    assert.equal(await packet('iso-a'),end);
    db.prepare("UPDATE radius_accounting SET updated_at=datetime(NOW_LOCAL(),'-3 hours')").run();
    assert.equal(await packet('iso-b'),3);
    assert.equal(await packet('iso-a'),end);
    assert.match(await page(),/Pool isolir penuh/);
    await post('radius/clear-stale');
    await radius.restart();
    assert.equal(await packet('iso-b'),3);
    assert.equal(await packet('iso-a',1),5);
    assert.equal(await packet('iso-a',3),5);
    assert.equal(await packet('iso-b'),3);
    const t=Date.now()+180000;
    const sync=(rows,at)=>lease.reconcile([{router,rows}],start,end,at,at);
    assert.equal(sync(null,t),false);
    assert.equal(sync([{name:'unknown'}],t+60000),false);
    assert.equal(lease.stats(start,end).free,0);
    sync(active,t+120000);
    assert.equal(lease.stats(start,end).free,0);
    sync([...active,{name:'iso-a',address:end}],t+180000);
    assert.equal(await packet('iso-a',2),5);
    assert.equal(lease.stats(start,end).free,0);
    sync(active,t+240000);
    sync(active,t+300000);
    assert.equal(lease.stats(start,end).free,1);
    assert.equal(await packet('iso-b'),end);
    assert.equal(await packet('iso-a',2),5);
    assert.equal(lease.stats(start,end).free,0);
    sync([...active,{name:'another-user',address:end}],t+360000);
    assert.equal(lease.stats(start,end).conflicts,1);
    assert.equal(await packet('iso-b'),3);
    sync(active,t+420000);
    sync(null,t+480000);
    sync(active,t+540000);
    assert.equal(lease.stats(start,end).free,0);
    sync(active,t+600000);
    assert.equal(lease.stats(start,end).free,1);
    const many=Array.from({length:9},(_,i)=>({name:'many-'+i,address:'10.10.99.'+(i+2)}));
    lease.reconcile([{router,rows:many}],start,'10.10.99.11',t+660000,t+660000);
    assert.equal(lease.stats(start,'10.10.99.11').warning,true);
    assert.equal(lease.stats(start,'10.10.99.12').warning,false);
    await require('./auto-isolation.cjs')({db,routerOS,packet,post,options});
    console.log('PASS isolation pool: live IP, UDP Accept/Reject, restart, missing API, delayed accounting, confirmed release');
  } finally {
    client.close();
    await radius.stop();
    routerOS.getAllRouters=configured;
    routerOS.getRadiusPppAddressConfig=config;
  }
};
