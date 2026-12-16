// Integration test. Run only on a disposable checkout with an empty database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const express = require('express');
const root = path.resolve(__dirname, '..');
assert.equal(process.cwd(), root);
assert.equal(process.env.RESTORE_FIXTURE, root);
assert(!fs.existsSync('database/billing.db') && !fs.existsSync('backups'));
const db = require('../config/database');
const service = require('../services/backupService');
const catalog = require('../services/billingItemsService');
const routerOS = require('../services/mikrotikService');
routerOS.getAllActiveSessionsMap = async () => new Map();

async function test() {
  const session = {isAdmin:true};
  const app = express();
  app.use(express.urlencoded({extended:true}));
  app.set('view engine','ejs');
  app.use((req,res,next) => {
    req.session = session;
    Object.assign(res.locals, {lang:'id', availableLangs:['id','en'], tz:'Asia/Jakarta', t:(key,fallback)=>fallback||key});
    next();
  });
  app.use('/admin',require('../routes/adminPortal'));
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/admin';
  const page = await fetch(baseUrl + '/mikrotik');
  const html = await page.text();
  assert.equal(page.status,200);
  assert.match(html,/Secret lokal/);
  const script = html.split('function localDisabled')[1].split('async function changeSecretStatus')[0];
  const control = new Function('function localDisabled'+script+';return secretControl')();
  assert.match(control({id:'*1',disabled:'true'},0),/>Enable</);
  assert.match(control({id:'*1',disabled:false},0),/>Disable</);
  // Exercise the rendered confirmation handler without touching network devices.
  const handler = html.split('  async function changeSecretStatus')[1].split('  async function loadSecrets')[0];
  let confirmed=false, refreshed=0, sent=0;
  const click = new Function('pppoeData','getRouterId','confirm','fetch','loadSecrets','alert',
    'function localDisabled'+script+'async function changeSecretStatus'+handler+';return changeSecretStatus')(
    [{id:'*A',name:'contoh',disabled:false}], ()=>'2', ()=>confirmed,
    async (path,options)=>{
      sent++;
      assert.equal(path,'/admin/api/mikrotik/secrets/*A/status?routerId=2');
      assert.deepEqual(JSON.parse(options.body),{name:'contoh',disabled:true});
      return {ok:true,json:async()=>({success:true,disabled:true})};
    },async()=>{refreshed++},assert.fail);
  await click(0,{});
  assert.equal(sent,0);
  confirmed=true;
  await click(0,{});
  assert.equal(sent,1);
  assert.equal(refreshed,1);
  const row = {'.id':'*A', name:'contoh', service:'pppoe', disabled:'false'};
  let writes=0, closed=0, ignore=false;
  const api = {
    close(){closed++},
    async send(words){
      if(words[0]==='/ppp/secret/print'){
        assert.deepEqual(words.slice(1),['?name=contoh','=.proplist=.id,name,service,disabled']);
        return [{...row}];
      }
      assert.deepEqual(words.slice(0,2),['/ppp/secret/set','=.id=*A']);
      assert.equal(words.length,3);
      assert.match(words[2],/^=disabled=(true|false)$/);
      if(!ignore) row.disabled=words[2].split('=')[2];
      writes++;
    }
  };
  const change=routerOS.setPppoeSecretDisabled;
  routerOS.setPppoeSecretDisabled=(...args)=>change(...args,async id=>{
    assert.equal(id,'2');
    return {api};
  });
  async function send(disabled,id='*A'){
    return (await fetch(baseUrl+'/api/mikrotik/secrets/'+id+'/status?routerId=2',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:'contoh',disabled}),redirect:'manual'
    })).status;
  }
  assert.equal(await send(true),200);
  assert.equal(row.disabled,'true');
  assert.equal(await send(true),200);
  assert.equal(writes,1);
  row.service='any';
  assert.equal(await send(false),200);
  assert.equal(row.disabled,'false');
  assert.equal(await send(true,'*B'),502);
  row.service='pptp';
  assert.equal(await send(true),502);
  assert.equal(writes,2);
  row.service='pppoe';
  ignore=true;
  assert.equal(await send(true),502);
  assert.equal(await send('false'),400);
  session.isAdmin=false;
  session.isCashier=true;
  assert.equal(await send(true),403);
  assert.equal(writes,3);
  assert.equal(closed,6);
  server.close();
}
test().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
