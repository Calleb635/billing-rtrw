const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const path = require('node:path');

async function check(staticOnly) {
  const app = express();
  if (!staticOnly) require('../routes/apkDownloads')(app);
  app.use(express.static(path.resolve(__dirname, '../public')));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    for (const oldName of ['billing-nusantara-1.2.13.apk','billing-rtrw.apk','AlijayaCustomer.apk']) {
      const old = await fetch('http://127.0.0.1:' + server.address().port + '/downloads/' + oldName);
      assert.equal(old.status, 404);
    }
    const name = 'billing-nusantara.apk';
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/downloads/' + name);
    assert.equal(response.status, 200);
    if (!staticOnly) {
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.match(response.headers.get('content-disposition'), /billing-nusantara\.apk/);
    }
    const hash = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
    const apk = require('node:fs').readFileSync(path.resolve(__dirname, '../public/downloads', name));
    assert.equal(apk.readUInt32LE(0), 0x04034b50);
    assert.equal(hash, createHash('sha256').update(apk).digest('hex'));
    console.log('PASS APK', staticOnly ? 'static' : 'route', name, response.status, hash);
  } finally { server.close(); }
}
check(false).then(() => check(true)).catch(err => { console.error(err); process.exitCode = 1; });
