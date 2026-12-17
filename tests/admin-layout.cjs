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
    await require('./reseller-layout.cjs')(page,visit);
    await visit('/admin?layout=1');
    await require('./onu-identity.cjs')(page, context.request, visit);
    await require('./network-map.cjs')(page,context.request,visit);
    await require('./invoice-actions.cjs')(page,visit);
    await page.setViewportSize({width:390,height:844});
    await visit('/admin?layout=1');
    assert(await page.locator('.network-overview').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await visit('/admin/settings');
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
