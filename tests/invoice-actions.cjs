const assert=require('node:assert/strict');
const billing=require('../services/billingService');

module.exports=async function testInvoiceActions(page,visit){
  const real=billing.getAllInvoices;
  const viewport=page.viewportSize();
  const sample={customer_id:51,customer_name:'Uji menu',customer_phone:'0800',period_month:1,
    period_year:2026,billing_kind:'monthly',amount:100000,discountAmount:0};
  billing.getAllInvoices=()=>[
    {...sample,id:98701,status:'unpaid',qris_amount_unique:100123},
    {...sample,id:98702,status:'paid'}
  ];
  try {
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:760});
      await visit('/admin/billing');
      const toggle=page.locator('.invoice-toggle');
      const unpaid=page.locator('#invoice-actions-98701');
      const paid=page.locator('#invoice-actions-98702');
      assert.equal(await toggle.count(),2);
      assert.equal(await page.locator('.invoice-menu:visible').count(),0);
      await toggle.first().click();
      assert(await unpaid.isVisible());
      assert(await unpaid.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && el.scrollHeight>el.clientHeight;
      }));
      assert.equal(await unpaid.locator('a').first().getAttribute('href'),'/admin/billing/98701/pdf');
      await unpaid.evaluate(el=>el.scrollTop=el.scrollHeight);
      const isolate=unpaid.locator('form[action$="/isolate"] button');
      await isolate.waitFor();
      assert(await unpaid.evaluate(el=>el.scrollTop>0));
      const prompt=page.waitForEvent('dialog');
      const click=isolate.click();
      const confirm=await prompt;
      assert.equal(confirm.type(),'confirm');
      await confirm.dismiss();
      await click;
      assert.equal(await unpaid.isVisible(),false);
      await toggle.last().click();
      assert.equal(await paid.locator('a[href$="/print-thermal"]').count(),1);
      assert.equal(await paid.locator('.discount-btn').count(),0);
      await page.keyboard.press('Escape');
      assert.equal(await paid.isVisible(),false);
      await toggle.first().click();
      await unpaid.locator('.discount-btn').click();
      assert(await page.locator('#discountModal').isVisible());
      assert.equal(await unpaid.isVisible(),false);
      await page.emulateMedia({media:'print'});
      assert.equal(await toggle.first().isVisible(),false);
      await page.emulateMedia({media:'screen'});
    }
    console.log('PASS scrollable invoice actions, paid and unpaid, confirmation, discount, print and mobile');
  }finally{
    billing.getAllInvoices=real;
    await page.setViewportSize(viewport);
  }
};
