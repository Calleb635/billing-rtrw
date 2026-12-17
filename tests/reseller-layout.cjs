const assert=require('node:assert/strict');
const db=require('../config/database');
const router=require('../services/mikrotikService');

module.exports=async(page,visit)=>{
  const previous=router.getAllActiveSessionsMap;
  router.getAllActiveSessionsMap=async()=>new Map();
  try{
    await visit('/admin/agents');
    assert.equal(await page.locator('.sidebar a[href="/admin/agents"]').count(),1);
    assert.equal(await page.locator('a[href="/admin/resellers"]').count(),0);
    await page.locator('button[onclick*="openModal(\'addAgentModal\')"]').click();
    const add=page.locator('#addAgentModal');
    for(const [name,value] of Object.entries({username:'reseller-ui',name:"Mitra O'Neil",password:'test-reseller-only',commission_rate:'7.25'})){
      await add.locator('[name="'+name+'"]').fill(value);
    }
    await Promise.all([page.waitForNavigation(),add.locator('button[type=submit]').click()]);
    const row=page.locator('tr').filter({hasText:'reseller-ui'});
    await row.locator('[title="Edit Reseller"]').click();
    assert.equal(await page.locator('#ea-name').inputValue(),"Mitra O'Neil");
    assert.equal(await page.locator('#editAgentForm [name=commission_rate]').inputValue(),'7.25');
    assert.equal(await page.locator('#ea-password').inputValue(),'');
    const id=db.prepare("SELECT id FROM agents WHERE username='reseller-ui'").pluck().get();
    await page.route('**/admin/agents/options',r=>r.continue());
    await visit('/admin/customers');
    const selector='#add_reseller_id option[value="'+id+'"]';
    assert((await page.locator(selector).textContent()).includes("Mitra O'Neil"));
    db.prepare("UPDATE agents SET name='Mitra Baru' WHERE id=?").run(id);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(s=>document.querySelector(s)?.textContent.includes('Mitra Baru'),selector);
    assert((await page.locator('#e_reseller_id option[value="'+id+'"]').textContent()).includes('Mitra Baru'));
    console.log('PASS unified reseller form, editing and synchronized customer options');
  }finally{
    router.getAllActiveSessionsMap=previous;
    db.prepare("DELETE FROM agents WHERE username='reseller-ui'").run();
  }
};
