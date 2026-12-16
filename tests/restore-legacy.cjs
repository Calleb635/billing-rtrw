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
  const app = express();
  app.set('view engine','ejs');
  app.use((req,res,next) => {
    req.session = { isAdmin: true };
    Object.assign(res.locals, {lang:'id', availableLangs:['id','en'], tz:'Asia/Jakarta', t:(key,fallback)=>fallback||key});
    next();
  });
  app.use('/admin',require('../routes/adminPortal'));
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const get = async route => {
    const r = await fetch(url + route, {redirect:'manual',signal:AbortSignal.timeout(10000)});
    const body = await r.text();
    assert.equal(r.status,200,body.slice(0,500));
    assert.match(body,/PelangganUji/);
    console.log('HTTP 200',route);
  };
  db.exec("INSERT INTO packages(id,name,price) VALUES(1,'PaketUji',100000); INSERT INTO customers(id,name,package_id) VALUES(1,'PelangganUji',1); INSERT INTO invoices(customer_id,period_month,period_year,amount) VALUES(1,1,2027,100000)");
  const file='backups/old.db';
  await db.backup(file);
  const old = new Database(file);
  old.exec('DROP TABLE customer_billing_items; DROP TABLE billing_catalog; DROP TABLE customer_custom_charges; DROP INDEX idx_invoice_creation_token; DROP INDEX idx_monthly_invoice_period');
  for (const col of ['billing_kind','line_items','creation_token','usage_period','package_billing_type']) old.exec('ALTER TABLE invoices DROP COLUMN '+col);
  old.close();
  const original = fs.readFileSync(file);
  db.exec("UPDATE customers SET name='SebelumRestore'");
  const result = await service.restoreDatabase('old.db');
  assert(result.success,result.error);
  assert(fs.readFileSync(file).equals(original));
  const safety = new Database('backups/'+result.preRestoreBackup,{readonly:true});
  assert.equal(safety.prepare('SELECT name FROM customers WHERE id=1').pluck().get(),'SebelumRestore');
  safety.close();
  const invoice = db.prepare('SELECT billing_kind,line_items,amount FROM invoices WHERE customer_id=1');
  assert.deepEqual(invoice.get(),{billing_kind:'monthly',line_items:'[]',amount:100000});
  assert.deepEqual(catalog.listCatalog(),[]);
  await get('/admin/customers');
  await get('/admin/billing?year=2027&month=1');
  const bad = new Database('backups/bad.db');
  bad.exec('CREATE TABLE customers(id); CREATE TABLE invoices(id); CREATE TABLE packages(id)');
  bad.close();
  assert.equal((await service.restoreDatabase('bad.db')).success,false);
  assert.equal(invoice.get().amount,100000);
  assert(!fs.readdirSync('database').some(n=>n.startsWith('.restore-')));
  const again = await service.restoreDatabase('old.db');
  assert(again.success,again.error);
  assert.equal(invoice.get().billing_kind,'monthly');
  console.log('PASS: backup, migration, invalid restore, repeat restore');
  server.close();
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
