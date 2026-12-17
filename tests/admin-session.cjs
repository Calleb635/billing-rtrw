const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const {once} = require('node:events');
const {chromium} = require('playwright-core');
assert.equal(process.env.RESTORE_FIXTURE,process.cwd());
const watchdog = require('../services/securityWatchdogService');
watchdog.isIpBlocked = () => false;
watchdog.recordAppLoginAttempt = async () => {};
let now = 0;
const admin = require('../middleware/adminSession')({secret:'test-only',secure:false,now:()=>Date.now()+now});
const app = express();
app.set('view engine','ejs');
app.use(express.urlencoded({extended:true}));
app.use('/admin',admin.cookie);
app.use(session({secret:'customer-only',name:'customer.sid',resave:false,saveUninitialized:false,cookie:{maxAge:86400000}}));
let leaves=0;
app.post('/admin/session-event',(req,res,next)=>{
  if(req.body.event==='leave')leaves++;
  next();
});
app.use('/admin',admin.guard);
app.use(express.static('public'));
app.use((req,res,next)=>{
  Object.assign(res.locals,{lang:'id',availableLangs:['id','en'],tz:'Asia/Jakarta',t:(k,v)=>v||k});
  next();
});
app.get('/customer/test',(req,res)=>{req.session.phone ||= 'test'; res.send(req.session.phone);});
app.get('/admin',(req,res,next)=>req.query.layout ? next() : req.session.isAdmin ?
  res.send('<!DOCTYPE html><html><head></head><body><button>Aktivitas</button></body></html>') : res.redirect('/admin/login'));
app.get('/admin/api/poll',(req,res)=>res.sendStatus(req.session.isAdmin ? 200 : 401));
app.use('/admin',require('../routes/adminPortal'));
app.use('/customer',require('../routes/customerPortal'));
const routePaths = name => require('../routes/'+name).stack.map(layer=>layer.route?.path).filter(Boolean);
const customerPaths = routePaths('customerPortal');
assert(!customerPaths.some(path=>/^\/(topup|ppob)(\/|$)/.test(path)));
assert(customerPaths.includes('/agent-topup/create'));
const apiPaths = routePaths('customerAPI');
assert(!apiPaths.some(path=>/^\/app\/(admin\/(digiflazz|customers\/topup)|customer\/(wallet|topup|ppob))(\/|$)/.test(path)));
assert(apiPaths.includes('/app/admin/agents/topup'));
assert(apiPaths.includes('/agent/topup/create'));
async function test(){
  await require('./mobile-customer-login.cjs')();
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const baseURL='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true});
  try {
    const context=await browser.newContext({baseURL});
    const api=context.request;
    await api.get('/customer/test');
    const customer=(await context.cookies()).find(c=>c.name==='customer.sid');
    assert(customer.expires>0);
    async function login(){
      const res=await api.post('/admin/login',{form:{username:'fixture',password:'fixture-only'},maxRedirects:0});
      assert.equal(res.status(),302);
      const cookie=(await context.cookies()).find(c=>c.name==='admin.sid');
      assert(cookie.httpOnly && cookie.expires===-1);
      return cookie;
    }
    const poll=async()=> (await api.get('/admin/api/poll',{maxRedirects:0})).status();
    async function open(){
      const page=await context.newPage();
      const ready=page.waitForResponse(r=>r.url().endsWith('/session-event') && r.status()===200);
      const doc=await page.goto('/admin');
      assert.match(doc.headers()['cache-control'],/no-store/);
      await ready;
      return page;
    }
    const original=await login();
    const first=await open();
    await require('./customer-portal.cjs')(context,baseURL);
    await require('./admin-layout.cjs')(context,baseURL);
    const second=await open();
    await first.close({runBeforeUnload:true});
    now+=29*60000;
    assert.equal(await poll(),200);
    const activity=second.waitForResponse(r=>r.url().endsWith('/session-event') && r.request().postData().includes('event=activity'));
    await second.keyboard.press('Tab');
    assert.equal((await activity).status(),200);
    now+=29*60000;
    assert.equal(await poll(),200);
    now+=60000;
    assert.equal(await poll(),401);
    await second.goto('/admin/login');
    await second.goBack();
    await second.waitForURL('**/admin/login');
    await second.close();
    const next=await login();
    assert.notEqual(original.value,next.value);
    const last=await open();
    await last.reload();
    await last.waitForTimeout(400);
    assert.equal(await poll(),200);
    const beforeClose=leaves;
    await last.close({runBeforeUnload:true});
    await new Promise(resolve=>setTimeout(resolve,6000));
    assert(leaves>beforeClose,'Chrome did not signal pagehide');
    assert.equal(await poll(),401);
    assert.equal((await context.cookies()).find(c=>c.name==='customer.sid').value,customer.value);
    await login();
    await api.get('/admin/logout',{maxRedirects:0});
    assert.equal(await poll(),401);
    // Drive the unattended page timer as well as the server's deadline.
    await login();
    const idle=await context.newPage();
    await idle.clock.install();
    const opened=idle.waitForResponse(r=>r.url().endsWith('/session-event'));
    await idle.goto('/admin');
    await opened;
    await idle.waitForTimeout(150);
    now+=30*60000;
    await idle.clock.fastForward(30*60000+500);
    await idle.waitForURL('**/admin/login',{timeout:8000});
    await idle.close();

    // Close the entire browser, then reopen the same persistent profile.
    const profile=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'billing-chrome-'));
    const launch=()=>chromium.launchPersistentContext(profile,{
      baseURL,executablePath:process.env.CHROME,headless:true
    });
    const before=await launch();
    try {
      await before.request.post('/admin/login',{form:{username:'fixture',password:'fixture-only'},maxRedirects:0});
      const tab=await before.newPage();
      await tab.goto('/admin');
      assert.equal(tab.url(),baseURL+'/admin');
      await tab.waitForTimeout(300);
    } finally {await before.close();}
    const after=await launch();
    try {
      const tab=await after.newPage();
      await tab.goto('/admin');
      assert.equal(tab.url(),baseURL+'/admin/login');
    } finally {await after.close();}
    console.log('PASS idle redirect and full Chrome restart using same profile');
    console.log('PASS admin session, real Chrome, multiple tabs, idle, back, reload and last close');
  } finally { await browser.close(); server.close(); }
}
test().then(()=>process.exit(0),err=>{console.error(err);process.exit(1)});
