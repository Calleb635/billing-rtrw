'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const crypto=require('node:crypto');

module.exports=async ({db,radius,settings,bind,page})=>{
  const client=await bind(0);
  let secret=settings.radius_secret;
  const attr=(type,data)=>Buffer.concat([Buffer.from([type,data.length+2]),Buffer.from(data)]);
  const hmac=bytes=>crypto.createHmac('md5',secret).update(bytes).digest();
  const proxy=attr(33,'fixture');
  const insert=db.prepare("INSERT INTO customers(name,pppoe_username,pppoe_password) VALUES (?,?,'test-only')");
  db.transaction(()=>{for(let i=0;i<1000;i++)insert.run('test-'+i,'user-'+i);})();
  function request(name,id){
    const nonce=crypto.randomBytes(16);
    const challenge=crypto.randomBytes(16);
    const digest=crypto.createHash('md5').update(Buffer.from([id])).update('test-only').update(challenge).digest();
    const packet=Buffer.concat([Buffer.alloc(20),attr(1,name),attr(7,[0,0,0,1]),
      attr(60,challenge),attr(3,Buffer.concat([Buffer.from([id]),digest])),proxy,attr(80,Buffer.alloc(16))]);
    packet[0]=1;packet[1]=id;packet.writeUInt16BE(packet.length,2);
    nonce.copy(packet,4);
    hmac(packet).copy(packet,packet.length-16);
    return packet;
  }
  function verify(packet,answer,code){
    assert.equal(answer[0],code);
    assert.equal(answer[1],packet[1]);
    assert.equal(answer.readUInt16BE(2),answer.length);
    const copy=Buffer.from(answer);
    packet.copy(copy,4,4,20);
    assert.deepEqual(crypto.createHash('md5').update(copy).update(secret).digest(),answer.subarray(4,20));
    assert.equal(copy[20],80);
    assert.equal(copy[21],18);
    copy.fill(0,22,38);
    assert.deepEqual(hmac(copy),answer.subarray(22,38));
    assert.deepEqual(copy.subarray(-proxy.length),proxy);
  }
  async function send(packet,code){
    const reply=once(client,'message',{signal:AbortSignal.timeout(2500)});
    client.send(packet,1812,'127.0.0.1');
    const [answer]=await reply;
    verify(packet,answer,code);
    return answer;
  }
  try {
    const packet=request('user-1',1);
    const first=await send(packet,2);
    assert.deepEqual(await send(packet,2),first);
    assert.equal(radius.getStatus().udp.Auth.retries,1);
    assert.equal(radius.getOnlineSessions().length,1);
    await send(request('not-registered',1),3);
    const packets=Array.from({length:50},(_,i)=>request('user-'+(i+2),i+2));
    const start=performance.now();
    await new Promise((resolve,reject)=>{
      const seen=new Set();
      const timer=setTimeout(()=>reject(Error('Incomplete UDP replies '+seen.size)),2500);
      function reply(answer){
        try {
          verify(packets[answer[1]-2],answer,2);
          seen.add(answer[1]);
          if(seen.size===packets.length){
            clearTimeout(timer);client.off('message',reply);resolve();
          }
        } catch(e){clearTimeout(timer);reject(e);}
      }
      client.on('message',reply);
      for(const p of packets)client.send(p,1812,'127.0.0.1');
    });
    console.log('PASS signed CHAP and duplicate replies, 50 loopback replies in '+Math.ceil(performance.now()-start)+' ms');
    assert.match(await page(),/Diagnostik UDP RADIUS/);
    const nas=db.prepare("INSERT INTO radius_nas(nasname,secret) VALUES (?,?)");
    nas.run('0.0.0.0/0','fallback-fixture');
    const id=nas.run('127.0.0.1','specific-fixture').lastInsertRowid;
    try {
      // Same datagram after a secret change must never use the old cached Accept.
      const ignored=once(client,'message',{signal:AbortSignal.timeout(180)});
      client.send(packet,1812,'127.0.0.1');
      await assert.rejects(ignored,{name:'AbortError'});
      const stats=radius.getStatus().udp.Auth;
      assert.equal(stats.signatures,1);
      assert.equal(stats.lastInvalid.source,'NAS #'+id);
      assert(!JSON.stringify(stats).includes('specific-fixture'));
      secret='specific-fixture';
      await send(request('user-88',99),2);
      const html=await page();
      assert(html.includes('tanda tangan tidak valid'));
      assert(html.includes('127.0.0.1 · NAS #'+id));
      assert(html.includes('secret="fallback-fixture" authentication-port='));
      console.log('PASS NAS signature diagnostics and secret precedence');
    } finally {
      db.prepare("DELETE FROM radius_nas WHERE nasname IN ('0.0.0.0/0','127.0.0.1')").run();
    }
  } finally {
    client.close();
    db.prepare("DELETE FROM radius_accounting WHERE username LIKE 'user-%'").run();
    db.prepare("DELETE FROM customers WHERE pppoe_username LIKE 'user-%'").run();
  }
};
