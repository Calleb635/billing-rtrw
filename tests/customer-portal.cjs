const assert = require('node:assert/strict');
const packages = require('../services/customerService');

module.exports = async function checkPortal(context,baseURL) {
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin===baseURL && (route.request().isNavigationRequest() || url.pathname.startsWith('/css/'))
      ? route.continue() : route.abort();
  });
  const data={name:'Paket Portal Uji 31',price:129000,is_active:1,speed_down:3,speed_up:2,speed_down_upto:10,speed_up_upto:5};
  const id=packages.createPackage(data).lastInsertRowid;
  const card=page.locator('[data-plan="'+id+'"]');
  const badge=card.locator('.pkg-speed-tag');
  async function visit(path) {
    const res=await page.goto(path);
    assert.equal(res.status(),200);
    assert.equal(page.url(),baseURL+path);
    assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(6, 13, 25)');
  }
  try {
    await visit('/customer/login');
    assert.equal((await badge.innerText()).trim(),'Up to 10 Mbps');
    assert.equal(await page.locator('.portal-version').innerText(),'Portal Pelanggan Internet v3.1');
    await page.setViewportSize({width:390,height:844});
    packages.updatePackage(id,{...data,speed_down_upto:12.5});
    await visit('/customer/login');
    assert.equal((await badge.innerText()).trim(),'Up to 12,5 Mbps');
    await visit('/customer/register');
    assert.match(await page.locator('option[value="'+id+'"]').first().textContent(),/Up to 12,5 Mbps/);
    packages.updatePackage(id,{...data,speed_down_upto:0});
    await visit('/customer/login');
    assert.equal((await badge.innerText()).trim(),'Upload up to 5 Mbps');
    packages.updatePackage(id,{...data,speed_down_upto:0,speed_up_upto:0});
    await visit('/customer/login');
    assert.equal(await card.count(),1);
    assert.equal(await badge.count(),0);
    assert.doesNotMatch(await card.innerText(),/High-Speed|[23] Mbps/);
    console.log('PASS customer portal: UpTo, edits, registration, no base fallback, dark theme and v3.1');
  } finally {
    packages.deletePackage(id);
    await page.close();
  }
};
