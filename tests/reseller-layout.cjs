const assert=require('node:assert/strict');
const db=require('../config/database');
const router=require('../services/mikrotikService');

module.exports=async(page,visit)=>{
  const previous=router.getAllActiveSessionsMap;
  router.getAllActiveSessionsMap=async()=>new Map();
  const pkg=db.prepare("INSERT INTO packages(name,price) VALUES('Up To 50 Mbps',150000)").run().lastInsertRowid;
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
    await page.route('**/admin/packages/*/commissions',r=>r.continue());
    await visit('/admin/packages');
    await page.locator('[data-rates="'+pkg+'"]').click();
    await page.locator('#rateFind').fill('reseller-ui');
    await page.locator('[data-agent="'+id+'"]').fill('10000');
    await page.locator('#rateSubmit').click();
    await page.getByText('Tersimpan',{exact:true}).waitFor();
    await visit('/admin/agents');
    assert.match(await page.locator('[data-package-rates="'+id+'"]').innerText(),/Up To 50 Mbps.*10\.000/);
    assert.equal(await page.locator('#topupForm').count(),1);
    assert.equal(await page.locator('button[onclick^="openTopup("]').count()>0,true);
    console.log('PASS reseller package editor and synchronized rates in Chrome');
    await page.route('**/admin/agents/options',r=>r.continue());
    await visit('/admin/customers');
    assert.equal(await page.locator('#topupBalanceModal, [onclick*="openTopup"], #v_balance').count(),0);
    assert.equal((await page.request.post('/admin/customers/1/topup',{form:{amount:'1000'},maxRedirects:0})).status(),404);
    const selector='#add_reseller_id option[value="'+id+'"]';
    assert((await page.locator(selector).textContent()).includes("Mitra O'Neil"));
    db.prepare("UPDATE agents SET name='Mitra Baru' WHERE id=?").run(id);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(s=>document.querySelector(s)?.textContent.includes('Mitra Baru'),selector);
    assert((await page.locator('#e_reseller_id option[value="'+id+'"]').textContent()).includes('Mitra Baru'));
    console.log('PASS unified reseller form, editing and synchronized customer options');
  }finally{
    db.prepare('DELETE FROM packages WHERE id=?').run(pkg);
    router.getAllActiveSessionsMap=previous;
    db.prepare("DELETE FROM agents WHERE username='reseller-ui'").run();
  }
};
