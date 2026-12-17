const assert=require('node:assert/strict');
const db=require('../config/database');
const router=require('../services/mikrotikService');
const axios=require('axios');

module.exports=async function testActions(page,visit,raw,cid){
  const viewport=page.viewportSize();
  const get=axios.get,profiles=router.getPppoeProfiles,sessions=router.getAllActiveSessionsMap;
  const url='http://fixture.invalid:7557';
  const server=db.prepare("INSERT INTO genieacs_servers(name,url,username,password,location) VALUES('Test',?,'','','')").run(url).lastInsertRowid;
  const nas=db.prepare("INSERT INTO radius_nas(nasname,shortname,secret,description,is_active) VALUES('192.0.2.41','test','fixture','Test',1)").run().lastInsertRowid;
  async function check(selector){
    const trigger=page.locator(selector).first();
    await trigger.click();
    const menu=page.locator('#'+await trigger.getAttribute('aria-controls'));
    assert(await menu.isVisible(),selector);
    assert(await menu.evaluate(el=>{
      const r=el.getBoundingClientRect();
      el.scrollTop=el.scrollHeight;
      return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && el.scrollTop>0;
    }),selector);
    await page.keyboard.press('Escape');
    assert(!await menu.isVisible());
    await trigger.click();
    return menu;
  }
  try{
    axios.get=async (path,...args)=>path===url+'/devices'?{data:[raw]}:get(path,...args);
    router.getPppoeProfiles=async()=>[];
    router.getAllActiveSessionsMap=async()=>new Map();
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:780});
      await visit('/admin?layout=1');
      await page.locator('#tab-mon').click();
      const onu=await check('#devices-tbody .row-toggle');
      assert.equal(await onu.locator('button').count(),6);
      await visit('/admin/acs?acs='+server);
      const device=await check('[aria-controls="actions-acs-0"]');
      assert((await device.locator('a').getAttribute('href')).includes(raw._id));
      await visit('/admin/radius-settings');
      await page.locator('#tab-btn-nas').click();
      const client=await check('[aria-controls="actions-radius-settings-'+nas+'"]');
      await client.locator('[title="Edit NAS Client"]').click();
      assert.equal(await page.locator('#edit_nas_id').inputValue(),String(nas));
      assert(!await client.isVisible());
      await visit('/admin/customers');
      const customer=await check('[aria-controls="actions-customers-'+cid+'"]');
      await customer.locator('[onclick*="openGenInvoice"]').click();
      assert(await page.locator('#genInvoiceModal').isVisible());
      assert.equal(await page.locator('#genInvoiceForm').getAttribute('action'),'/admin/customers/'+cid+'/billing/generate');
    }
    console.log('PASS scrollable actions for monitoring, ACS, NAS and customers on desktop and mobile');
  }finally{
    axios.get=get;
    router.getPppoeProfiles=profiles;
    router.getAllActiveSessionsMap=sessions;
    db.prepare('DELETE FROM radius_nas WHERE id=?').run(nas);
    db.prepare('DELETE FROM genieacs_servers WHERE id=?').run(server);
    await page.setViewportSize(viewport);
  }
};
