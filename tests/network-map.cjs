const assert=require('node:assert/strict');
const db=require('../config/database');
const maps=require('../services/networkMap');
const odp=require('../services/odpService');
module.exports=async function testMap(page,api,visit){
  const sample={action:'import',points:[
    {name:'Server Uji',kind:'server',key:'a',xy:[-6,106]},
    {name:'POP Uji',kind:'pop',key:'b',xy:[-6,106.1]},
    {name:'Closure Uji',kind:'closure',key:'c',xy:[-6,106.2]},
    {name:'ODC Uji',kind:'odc',key:'d',xy:[-6,106.3],capacity:2},
    {name:'ODP Uji',kind:'odp',key:'e',xy:[-6,106.4],capacity:8}
  ],fibers:[{name:'Jalur 1',src:'d',dst:'e',path:[[-6,106.3],[-6.1,106.32],[-6,106.4]]}]};
  assert.equal(maps.save(sample,true).saved,6);
  assert.equal(maps.save(sample,true).skipped,6);
  const box=db.prepare("SELECT * FROM odps WHERE name='ODP Uji'").get();
  const cid=db.prepare("INSERT INTO customers(name,odp_id) VALUES('Pelanggan Peta',?)").run(box.id).lastInsertRowid;
  assert.equal(odp.getOdpPortUsage(box.id).remaining,7);
  assert.throws(()=>maps.save({...sample,fibers:[...sample.fibers,{...sample.fibers[0],dst:'c'},{...sample.fibers[0],dst:'b'}]},true),/penuh/);
  assert.equal(db.prepare('SELECT count(*) n FROM network_fibers').get().n,1);
  assert.throws(()=>maps.save({points:[{kind:'pop',xy:[99,0],name:'Invalid'}]}),/Koordinat/);
  await page.route('**/js/network-*.js',r=>r.continue());
  await page.route('**/admin/map-assets/leaflet/**',r=>r.continue());
  await visit('/admin/map');
  await page.waitForSelector('#map path.net-flow',{state:'attached'});
  assert.equal(await page.locator('#map path.net-flow').evaluate(el=>getComputedStyle(el).animationName),'net-flow');
  assert.equal(await page.locator('#map .net-pin').count(),4);
  await page.locator('#net-new').click();
  await page.locator('#net-preview').click({position:{x:50,y:65}});
  await page.locator('#net-preview').click({position:{x:110,y:120}});
  await page.waitForSelector('#net-preview path',{state:'attached'});
  await page.locator('#net-close').click();
  assert.deepEqual(await page.locator('.data-tabs-nav [data-kind]').evaluateAll(ns=>ns.map(n=>n.dataset.kind)),['server','pop','closure','odc','odp','customer']);
  assert.match(await page.locator('#customersTableBody').innerText(),/1:8 · Sisa 7 port/);
  await page.locator('[data-kind="odc"]').click();
  assert.match(await page.locator('#odc-tab').innerText(),/1:2 · Sisa 1 port/);
  await page.locator('[data-add="odc"]').click();
  assert.equal(await page.locator('#net-form option').count(),4);
  await page.locator('#net-close').click();
  const decoded=await page.evaluate(async sample=>{
    const blob=NetworkKMZ.write(sample.points,sample.fibers);
    return NetworkKMZ.read(new File([blob],'test.kmz'));
  },sample);
  assert.equal(decoded.points[4].capacity,8);
  assert.deepEqual(decoded.fibers[0].path,sample.fibers[0].path);
  const token=await page.locator('#net-tools').getAttribute('data-token');
  const post=(data,t=token)=>api.post('/admin/map/network',{headers:{'X-Map-Token':t},multipart:{network:JSON.stringify(data)}});
  assert.equal((await post(sample,'wrong')).status(),403);
  assert.equal((await (await post({...decoded,action:'import'})).json()).skipped,6);
  const added=await post({points:[{kind:'server',name:'Server Baru',xy:[1,2]}]});
  assert.equal((await added.json()).saved,1);
  const CFB=require('xlsx').CFB;
  const archive=CFB.utils.cfb_new();
  CFB.utils.cfb_add(archive,'doc.kml',Buffer.from('<kml><Placemark><name>ODC X</name><Point><coordinates>110,-7</coordinates></Point></Placemark></kml>'));
  const compressed=CFB.write(archive,{type:'buffer',fileType:'zip',compression:true});
  await page.locator('#net-import').click();
  await page.locator('#net-form [name=file]').setInputFiles({name:'existing.kmz',mimeType:'application/vnd.google-earth.kmz',buffer:compressed});
  await page.locator('#net-summary').filter({hasText:'ODC 1'}).waitFor();
  await page.locator('#net-close').click();
  const imported=await page.evaluate(async()=>{
    const xml='<kml><Folder><name>POP</name><Placemark><name>Lokasi</name><Point><coordinates>106,-6,0</coordinates></Point></Placemark></Folder></kml>';
    return NetworkKMZ.read(new File([xml],'test.kml'));
  });
  assert.equal(imported.points[0].kind,'pop');
  assert.deepEqual(imported.points[0].xy,[-6,106]);
  db.prepare('DELETE FROM customers WHERE id=?').run(cid);
  db.prepare('DELETE FROM odps WHERE id=?').run(box.id);
  db.exec('DELETE FROM network_points');
  console.log('PASS map tabs, splitter availability, capacity rollback, KMZ roundtrip, auth and KML import');
};
