const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const root = path.resolve(__dirname,'..');
assert.equal(process.env.RESTORE_FIXTURE,root);
assert.equal(process.cwd(),root);
assert(!fs.existsSync('.git') && !fs.existsSync('database/billing.db'));
delete process.env.pm_id;

async function test(){
  const remote = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'billing-origin-'));
  const git = (...args) => require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();
  function setup(dir){
    git('-C',dir,'init','-b','main');
    git('-C',dir,'config','user.email','fixture@example.org');
    git('-C',dir,'config','user.name','Billing test');
  }
  function commit(file,data){
    fs.writeFileSync(path.join(remote,file),data);
    git('-C',remote,'add',file);
    git('-C',remote,'commit','-m','change '+file);
  }
  const legacy = process.env.PREVIOUS_PANEL === '1';
  const release = fs.readFileSync('release-notes.json','utf8');
  const version = fs.readFileSync('version.txt','utf8').trim();
  assert.equal(JSON.parse(release).version,version);
  // Only the temporary fixture is rewritten.
  fs.unlinkSync('release-notes.json');
  fs.unlinkSync('version.txt');
  setup(remote);
  commit('version.txt','B 4.8.1-R27');
  commit('sample.txt','old');
  setup(root);
  git('remote','add','origin','https://invalid.invalid/other.git');
  git('config','url.'+remote+'.insteadOf','https://github.com/Calleb635/billing-rtrw.git');
  git('pull',remote,'main');
  const db = require('../config/database');
  db.exec("INSERT INTO customers(name) VALUES('Uji update')");
  const updater = require('../services/githubUpdateService');
  const settings = fs.readFileSync('settings.json','utf8');
  fs.writeFileSync('keep-local.txt','local');
  const app = express();
  app.set('view engine','ejs');
  const session = {isAdmin:true};
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next)=>{
    req.session=session;
    Object.assign(res.locals,{lang:'id',availableLangs:['id','en'],tz:'Asia/Jakarta',t:(k,v)=>v||k});
    next();
  });
  app.use('/admin',require('../routes/adminPortal'));
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/admin/update';
  const page = async()=>{
    const res=await fetch(url,{redirect:'manual'});
    const body=await res.text();
    assert.equal(res.status,200,body.slice(0,400));
    assert.match(body,/Calleb635\/billing-rtrw/);
    return body;
  };
  assert.match(await page(),/Terbaru/);
  commit('sample.txt','new');
  commit('release-notes.json',release);
  commit('version.txt',version);
  const body=await page();
  assert.match(body,/Update Sekarang/);
  if (legacy) {
    assert.match(body,/Commit server/);
  } else {
    assert.match(body,/B 4\.8\.1-R27/);
    assert(body.includes(version));
    assert.match(body,/Keterangan pembaruan/);
    assert(body.includes(JSON.parse(release).id[0]));
    assert.doesNotMatch(body,/Commit server|Commit GitHub|> main<|commit baru/i);
  }
  const target=git('-C',remote,'rev-parse','HEAD');
  assert(body.includes('name="commit" value="'+target+'"'));
  session.isAdmin=false;
  session.isCashier=true;
  const blocked=await fetch(url.replace('/update','/api/system/update'),{method:'POST',redirect:'manual'});
  assert.equal(blocked.status,403);
  session.isCashier=false;
  session.isAdmin=true;
  const submit=token=>fetch(url+'/run',{method:'POST',body:new URLSearchParams({token,commit:target}),redirect:'manual'});
  assert.equal((await submit('bad')).status,403);
  assert.equal((await submit(session.updateToken)).status,302);
  assert.equal(session._msg.type,'success',session._msg.text);
  assert.equal(git('rev-parse','HEAD'),target);
  assert.equal(fs.readFileSync('sample.txt','utf8'),'new');
  assert.equal(fs.readFileSync('keep-local.txt','utf8'),'local');
  assert.equal(fs.readFileSync('settings.json','utf8'),settings);
  assert.equal(db.prepare('SELECT name FROM customers').pluck().get(),'Uji update');
  assert(fs.readdirSync('backups').some(n=>n.endsWith('.db')));
  assert.equal(fs.readFileSync('version.txt','utf8').trim(),version);
  const latest = await page();
  assert.match(latest,/Terbaru/);
  if (legacy) {
    console.log('PASS previous admin panel installed '+version+' via POST /admin/update/run');
    server.close();
    return;
  }
  assert.doesNotMatch(latest,/Update Sekarang|Commit server|Commit GitHub/);
  assert(latest.includes(version));
  commit('sample.txt','third');
  assert.match(await page(),/Pembaruan tersedia/);
  await assert.rejects(updater.run(target),/Versi di GitHub/);
  fs.writeFileSync('sample.txt','admin modified');
  await assert.rejects(updater.run(),/Git menolak/);
  assert.equal(fs.readFileSync('sample.txt','utf8'),'admin modified');
  commit('settings.json','{}');
  await assert.rejects(updater.run(),/konfigurasi/);
  assert.equal(git('rev-parse','HEAD'),target);
  assert.equal(fs.readdirSync('backups').filter(name=>name.startsWith('settings_')).length,2);
  server.close();
  console.log('PASS GitHub admin: fixed repo, commit check, backup, fast-forward, stale request, local conflict and protected settings');
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
