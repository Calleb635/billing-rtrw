const assert = require('node:assert/strict');

module.exports = async function checkLayout(context,baseURL) {
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && (route.request().isNavigationRequest() || url.pathname.startsWith('/css/'))
      ? route.continue() : route.abort();
  });
  async function visit(path) {
    const response = await page.goto(path);
    assert.equal(response.status(),200,path);
    assert.equal(page.url(),baseURL+path);
  }
  try {
    await visit('/admin?layout=1');
    assert(await page.locator('.network-overview h1').isVisible());
    assert.equal(await page.locator('.sidebar a[href="/admin/whatsapp"]').count(),1);
    assert.equal(await page.locator('a:is([href="/admin/digiflazz"],[href="/admin/voice-assistant"],[href="/admin/whatsapp/live-chat"])').count(),0);
    const toggles = page.locator('#sidebar .sb-toggle');
    assert.equal(await toggles.count(),4);
    for (const key of ['billing','finance','user_management','system']) {
      const btn = page.locator('[aria-controls="sb-'+key+'"]');
      const panel = page.locator('#sb-'+key);
      assert.equal(await panel.evaluate(p=>p.inert && !p.offsetHeight),true,key);
      await btn.click();
      await page.waitForFunction(id=>{
        const p=document.getElementById(id);
        return !p.inert && p.offsetHeight>0 && p.offsetHeight===p.firstElementChild.scrollHeight;
      },'sb-'+key);
      assert.equal(await btn.getAttribute('aria-expanded'),'true');
      await btn.press('Enter');
      await page.waitForFunction(id=>{
        const p=document.getElementById(id);
        return p.inert && !p.offsetHeight;
      },'sb-'+key);
    }
    console.log('PASS four collapsible sidebar sections and keyboard navigation');
    await page.emulateMedia({reducedMotion:'reduce'});
    const sidebar = page.locator('#sidebar');
    const position = () => sidebar.evaluate(el=>el.scrollTop);
    async function followMenu(path) {
      const link = sidebar.locator('a[href="'+path+'"]');
      await link.evaluate(el=>el.scrollIntoView({block:'center'}));
      const before = await position();
      assert(before>0, path);
      await Promise.all([page.waitForURL(baseURL+path),link.click()]);
      assert.equal(await position(),before,path);
      assert.equal(await sidebar.locator('.sb-toggle[aria-expanded="true"]').count(),2);
    }
    for (const id of ['billing','system']) await sidebar.locator('[aria-controls="sb-'+id+'"]').click();
    await followMenu('/admin/monitoring');
    const last = await position();
    await page.reload();
    assert.equal(await position(),last);
    await followMenu('/admin/packages');
    await page.emulateMedia({reducedMotion:'no-preference'});
    console.log('PASS sidebar position across Monitoring Sistem, reload and Paket Internet');
    await require('./reseller-layout.cjs')(page,visit);
    await visit('/admin/whatsapp');
    assert.equal(await sidebar.locator('a[href="/admin/whatsapp/broadcast"]').count(),0);
    assert.equal(await page.locator('a.wa-tab[href="/admin/whatsapp/broadcast"]').count(),1);
    await visit('/admin/whatsapp/broadcast');
    assert.equal(await sidebar.locator('a.active[href="/admin/whatsapp"]').count(),1);
    assert.equal(await page.locator('#broadcastForm').count(),1);
    console.log('PASS customer wallet removed, reseller topup and WhatsApp broadcast tab retained');
    await visit('/admin?layout=1');
    await require('./onu-identity.cjs')(page, context.request, visit);
    await require('./network-map.cjs')(page,context.request,visit);
    await require('./invoice-actions.cjs')(page,visit);
    await page.setViewportSize({width:390,height:844});
    await visit('/admin?layout=1');
    assert(await page.locator('.network-overview').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await visit('/admin/settings');
    await page.locator('#bottomNav button').click();
    assert.equal(await page.locator('#sb-system .sb-item.active').count(),1);
    assert.equal(await page.locator('#sb-system').evaluate(el=>el.inert),false);
    await page.emulateMedia({reducedMotion:'reduce'});
    const billing = page.locator('[aria-controls="sb-billing"]');
    if (await billing.getAttribute('aria-expanded')==='true') await billing.click();
    await billing.click();
    assert(await page.locator('#sb-billing').evaluate(el=>el.offsetHeight>0 && getComputedStyle(el).transitionDuration==='0s'));
    const mobileLink = sidebar.locator('a[href="/admin/monitoring"]');
    await mobileLink.evaluate(el=>el.scrollIntoView({block:'center'}));
    const mobileTop = await position();
    assert(mobileTop>0);
    await Promise.all([page.waitForURL(baseURL+'/admin/monitoring'),mobileLink.click()]);
    await page.locator('#bottomNav button').click();
    assert.equal(await position(),mobileTop);
    await visit('/admin/settings');
    await page.emulateMedia({reducedMotion:'no-preference'});
    console.log('PASS mobile sidebar, active section and reduced motion');
    assert(await page.locator('h6').filter({hasText:'Pengaturan Mesin AI'}).isVisible());
    assert.equal(await page.locator('[name^="digiflazz_"]').count(),0);
    assert(await page.locator('[name="qris_static_enabled"]').isVisible());
    assert.equal(await page.locator('details.gateway-config').count(),4);
    for (const prefix of ['tripay','midtrans','xendit','duitku']) {
      const input=page.locator('[name="'+prefix+'_enabled"]');
      const summary=page.locator('details.gateway-config').filter({has:input}).locator('summary');
      assert.equal(await input.isVisible(),false);
      await summary.click();
      assert(await input.isVisible());
      await input.selectOption({index:1});
      await summary.press('Enter');
      assert.equal(await input.isVisible(),false);
      assert(await input.evaluate(el=>new FormData(el.form).get(el.name)===el.options[1].value));
    }
    await require('./vpn.cjs')(page,context.request);
    await visit('/admin/sidebar-settings');
    assert.doesNotMatch(await page.content(),/feature_password|donasi|aktivasi|menu_state\[(voice_assistant|digiflazz|whatsapp_live_chat)\]/i);
    const invalid=await context.request.post('/admin/sidebar-settings',{form:{'menu_state[reports]':'hidden'}});
    assert.equal(invalid.status(),403);
    const choice=page.locator('[name="menu_state[reports]"]');
    const initial=await choice.inputValue();
    for (const state of [initial==='visible'?'hidden':'visible',initial]) {
      await choice.selectOption(state);
      await Promise.all([page.waitForNavigation(),page.locator('.menu-save button').click()]);
      assert.equal(await choice.inputValue(),state);
    }
    console.log('PASS dashboard, mobile gateways, QRIS, AI, WhatsApp, sidebar persistence and form protection');
  } finally {await page.close();}
};
