'use strict';
const assert = require('node:assert/strict');
const {runDailyIsolation,runPrepaidExpiry,shouldIsolate}=require('../services/autoIsolation');
const customers=require('../services/customerService');

module.exports=async ({db,routerOS,packet,post,options})=>{
  const original=routerOS.kickPppoeUser;
  const kicks=[];
  routerOS.kickPppoeUser=async (name,id)=>{kicks.push([name,id]);return 1;};
  const router=db.prepare("INSERT INTO routers(name,host,user,password) VALUES('lab','127.0.0.1','test','test')").run().lastInsertRowid;
  const pkg=type=>db.prepare('INSERT INTO packages(name,billing_type) VALUES (?,?)').run(type,type).lastInsertRowid;
  const pre=pkg('prepaid'), postpaid=pkg('postpaid');
  const past='2000-01-01 23:59:59', future='2099-01-01 23:59:59';
  const add=(name,auto,ip,expiry=past,plan=pre,status='active')=>db.prepare(`
      INSERT INTO customers (name,pppoe_username,pppoe_password,static_ip,is_radius,connection_type,
        router_id,package_id,expired_at,auto_isolate,isolate_day,status)
      VALUES (?,?,'fixture',?,1,'pppoe',?,?,?,?,1,?)`).run(name,name,ip,router,plan,expiry,auto,status).lastInsertRowid;
  const bill=(id,kind='monthly')=>db.prepare(`INSERT INTO invoices
      (customer_id,period_month,period_year,amount,status,billing_kind) VALUES (?,1,2027,10000,'unpaid',?)`).run(id,kind);
  const state=id=>db.prepare('SELECT status FROM customers WHERE id=?').pluck().get(id);
  try {
    const settings={...options,radius_ip_pool_enabled:'1',radius_isolir_ip_pool_start:'10.91.1.2',radius_isolir_ip_pool_end:'10.91.1.15'};
    assert.equal((await post('radius-settings',settings)).type,'success');
    const security=add('pos-security',0,'10.80.0.2');
    const rt=add('rumah-rt',0,'10.80.0.3');
    bill(security);bill(rt);
    const edited=customers.getCustomerById(rt);
    delete edited.auto_isolate;
    customers.updateCustomer(rt,edited);
    assert.equal(customers.getCustomerById(rt).auto_isolate,0);
    const suspended=add('manual-hold',0,'10.80.0.4',past,pre,'suspended');
    const expired=add('exp-login',1,'10.80.0.5');
    db.prepare('UPDATE customers SET isolate_day=31 WHERE id=?').run(expired);
    assert.equal(shouldIsolate(customers.getCustomerById(expired),'2027-01-02 01:00:00'),true);
    const active=add('paid-active',1,'10.80.0.6',future);
    bill(active,'one_time');
    assert.equal(await packet('pos-security'),'10.80.0.2');
    assert.equal(await packet('rumah-rt'),'10.80.0.3');
    assert.match(String(await packet('manual-hold')),/^10\.91\.1\./);
    assert.match(String(await packet('exp-login')),/^10\.91\.1\./);
    assert.equal(state(expired),'suspended');
    assert.equal(await packet('paid-active'),'10.80.0.6');
    const due=add('pre-due',1,'10.80.0.7',future);
    const ordinary=add('post-due',1,'10.80.0.8',null,postpaid);
    const connected=add('pre-online',1,'10.80.0.9');
    bill(due);bill(ordinary);
    const check={...customers.getCustomerById(due),isolate_day:15};
    assert.equal(shouldIsolate(check,'2027-01-14 23:59:59'),false);
    assert.equal(shouldIsolate(check,'2027-01-15 00:00:00'),true);
    assert.equal(shouldIsolate({...check,expired_at:'2027-01-10'},'2027-01-10 13:00:00',true),false);
    assert.equal(await runPrepaidExpiry(),1);
    assert.equal(state(connected),'suspended');
    assert.equal(state(due),'active');
    assert.equal(await runDailyIsolation(),2);
    assert.equal(state(due),'suspended');
    assert.equal(state(ordinary),'suspended');
    assert.equal(state(active),'active');
    assert.equal(state(suspended),'suspended');
    assert.deepEqual(kicks,[['pre-online',router],['pre-due',router],['post-due',router]]);
    assert.equal(state(security),'active');
    assert.equal(state(rt),'active');
    assert.equal(await packet('pos-security'),'10.80.0.2');
    assert.equal(await packet('rumah-rt'),'10.80.0.3');
    assert.equal((await post('radius-settings',{...settings,radius_isolir_action:'reject'})).type,'success');
    assert.equal(await packet('pos-security'),'10.80.0.2');
    assert.equal(await packet('manual-hold'),3);
    console.log('PASS fasum: expired + unpaid OFF stays active on daily, expiry and UDP PPP login; manual hold retained; ON expiry and invoice rules passed');
  } finally {
    routerOS.kickPppoeUser=original;
  }
};
