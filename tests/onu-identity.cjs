const assert = require('node:assert/strict');
const {identity, customerMatcher} = require('../services/onuIdentity');
const db = require('../config/database');
const devices = require('../services/customerDeviceService');
const router = require('../services/mikrotikService');

module.exports = async function testOnu(page, api, visit) {
  const id = '00259E-HG8145V5-48575443198373B0';
  const sn = '48575443198373B0';
  const raw = {
    _id:id, _tags:[],
    _lastInform:'2026-12-17T15:10:11.000Z',
    _updatedAt:'2026-12-17T15:11:12.000Z',
    VirtualParameters:{pppoeUsername:{_value:'onu-fixture'}},
    InternetGatewayDevice:{DeviceInfo:{SoftwareVersion:{_value:'V5R021C10S235'}}}
  };
  const other = {_id:'00259E-HG8145V5-OTHER',_tags:['zone','00260']};
  assert.deepEqual(identity(raw),{id,tags:[],serialNumber:sn,model:'HG8145V5'});
  assert.equal(identity({_id:id,_deviceId:{_SerialNumber:'ACTUAL'}}).serialNumber,'ACTUAL');
  assert.equal(identity({Device:{DeviceInfo:{ModelName:{_value:'TR181'}}}}).model,'TR181');
  assert.equal(identity({_id:'opaque'}).serialNumber,'-');
  const row = {id:1,genieacs_tag:'00259'};
  assert.equal(customerMatcher([row])(identity(raw)),null);
  assert.equal(customerMatcher([row])(identity({...raw,_tags:'00259'})),row);
  assert.equal(customerMatcher([row,{...row,id:2}])(identity({...raw,_tags:['00259']})),null);
  for (const value of [id,sn]) assert.equal(customerMatcher([{id:2,genieacs_tag:value.toLowerCase()}])(identity(raw)).id,2);

  const list = devices.listAllDevices, get = devices.getCustomerDeviceData;
  const sessions = router.getActivePppoeSessionsMap;
  const {onuTimes, timestamp} = require('../services/onuTime');
  assert.equal(timestamp({_value:Date.parse(raw._lastInform)}),raw._lastInform);
  assert.equal(timestamp(String(Date.parse(raw._lastInform)/1000)),raw._lastInform);
  assert.equal(timestamp('-'),'');
  assert.equal(onuTimes({_lastInform:'invalid'}).lastInform,'—');
  assert.equal(onuTimes({Events:{Inform:{_value:raw._lastInform}}}).lastSyncRaw,raw._lastInform);
  const refresh = devices.requestRefresh;
  const ids = [];
  try {
    const insert=db.prepare('INSERT INTO customers(name,genieacs_tag,pppoe_username) VALUES(?,?,?)');
    ids.push(insert.run('Rumah Uji','00259','ONU-FIXTURE').lastInsertRowid);
    ids.push(insert.run('Kantor Uji','00260','other-fixture').lastInsertRowid);
    devices.listAllDevices=async()=>({ok:true,devices:[raw,other]});
    devices.getCustomerDeviceData=async token=>devices.mapDeviceData(raw,token);
    router.getActivePppoeSessionsMap=async()=>new Map();
    devices.requestRefresh=async token=>({ok:token===id,message:'Queued'});
    const result = await (await api.get('/admin/api/devices')).json();
    assert.equal(result.devices?.[0].displayTag,'00259',result.detail);
    assert.equal(result.devices[1].displayTag,'00260');
    assert.equal(result.devices[1].customerName,'Kantor Uji');
    assert.equal((await (await api.get('/admin/api/devices?search=Rumah%20Uji')).json()).total,1);
    page.on('pageerror',err=>console.error('Dashboard:',err.message));
    page.on('console',msg=>{ if(msg.text().startsWith('Monitoring ONU:')) console.error(msg.text()); });
    await page.route('**/admin/api/devices*',r=>r.continue());
    await page.locator('#tab-mon').click();
    const first=page.locator('#devices-tbody tr').first();
    await first.locator('.btn-dev-detail').waitFor({state:'attached'});
    const text=await first.innerText();
    for (const part of ['00259','Rumah Uji','HG8145V5',sn]) assert(text.includes(part),part);
    assert.equal(await first.locator('.btn-dev-detail').getAttribute('data-tag'),id);
    await page.route('**/admin/api/device/*',r=>r.continue());
    const before=onuTimes(raw);
    assert.notEqual(before.lastInform,before.lastSync);
    assert(text.includes(before.lastInform) && text.includes(before.lastSync));
    await page.route('**/admin/acs/api/refresh/*',r=>r.continue());
    page.once('dialog',d=>d.accept());
    const pending=page.waitForResponse(r=>r.url().includes('/admin/acs/api/refresh/'));
    await first.locator('.row-toggle').click();
    await first.locator('.btn-dev-summon').click();
    assert.equal((await (await pending).json()).success,true);
    const detail = await (await api.get('/admin/api/device/'+id)).json();
    assert.equal(detail.lastSyncRaw,raw._updatedAt);
    raw._updatedAt = '2026-12-17T15:13:14.000Z';
    const after=onuTimes(raw);
    await first.getByText(after.lastSync,{exact:true}).waitFor({state:'attached'});
    await first.locator('.row-toggle').click();
    await first.locator('.btn-dev-detail').click();
    await page.locator('#device-detail code').first().waitFor();
    assert((await page.locator('#device-detail').innerText()).includes('00259'));
    assert(!(await page.locator('#device-detail').innerText()).includes(id));
    const modal=await page.locator('#device-detail').innerText();
    assert(!/Invalid/i.test(modal) && modal.includes(before.lastInform) && modal.includes(after.lastSync));
    await visit('/admin/acs/device/'+id);
    const banner=await page.locator('.status-banner').innerText();
    assert(!/Invalid/i.test(banner) && banner.includes(before.lastInform) && banner.includes(after.lastSync));
    console.log('PASS Last Inform and Last Sync in both views after simulated Summon');
    const fields=await page.locator('.info-row').allTextContents();
    for (const [label,value] of [['Tag/ID','00259'],['Model','HG8145V5'],['Serial Number',sn],['SW Version','V5R021C10S235']]) {
      assert(fields.some(v=>v.trim().startsWith(label) && v.trim().slice(label.length).trim()===value),label);
    }
    await require('./row-actions.cjs')(page,visit,raw,ids[0]);
    console.log('PASS ONU dashboard and GenieACS Pro detail with billing tags and composite ID');
  } finally {
    devices.requestRefresh=refresh;
    devices.listAllDevices=list;
    devices.getCustomerDeviceData=get;
    router.getActivePppoeSessionsMap=sessions;
    for (const id of ids) db.prepare('DELETE FROM customers WHERE id=?').run(id);
  }
};
