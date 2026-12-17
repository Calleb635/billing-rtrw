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
  db.prepare('UPDATE customers SET lat=?,lng=? WHERE id=?').run('-6.1234567','106.7654321',cid);
  const noGps=db.prepare("INSERT INTO customers(name) VALUES('Pelanggan Tanpa GPS')").run().lastInsertRowid;
  const badGps=db.prepare("INSERT INTO customers(name,lat,lng) VALUES('GPS Salah','-91','105')").run().lastInsertRowid;
  assert.equal(odp.getOdpPortUsage(box.id).remaining,7);
  assert.throws(()=>maps.save({...sample,fibers:[...sample.fibers,{...sample.fibers[0],dst:'c'},{...sample.fibers[0],dst:'b'}]},true),/penuh/);
  assert.equal(db.prepare('SELECT count(*) n FROM network_fibers').get().n,1);
  assert.throws(()=>maps.save({points:[{kind:'pop',xy:[99,0],name:'Invalid'}]}),/Koordinat/);
  await page.route('**/js/network-*.js*',r=>r.continue());
  await page.route('**/admin/map-assets/leaflet/**',r=>r.continue());
  const setTheme=async theme=>page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
  async function checkTheme(selector){
    const bg=()=>page.locator(selector).first().evaluate(el=>getComputedStyle(el).backgroundColor);
    await setTheme('dark');
    const night=await bg();
    assert.notEqual(night,'rgb(255, 255, 255)');
    await setTheme('light');
    assert.notEqual(await bg(),night);
    await setTheme('dark');
  }
  const errors=[];
  const recordError=err=>errors.push(err.stack);
  page.on('pageerror',recordError);
  await visit('/admin/map');
  await checkTheme('.data-tabs-panel');
  await page.waitForSelector('#map path.net-flow',{state:'attached'});
  assert.equal(await page.locator('#map path.net-flow').evaluate(el=>getComputedStyle(el).animationName),'net-flow');
  assert.equal(await page.locator('#map .net-pin').count(),4);
  await page.locator('#net-new').click();
  assert(!await page.locator('#net-editor').isVisible());
  await page.locator('#map').click({position:{x:135,y:95}});
  await page.locator('#map').click({position:{x:200,y:145}});
  await page.waitForSelector('#map path.fiber-draft',{state:'attached'});
  assert.equal(await page.locator('#map .fiber-handle').count(),2);
  await page.locator('#net-undo').click();
  assert.equal(await page.locator('#map .fiber-handle').count(),1);
  await page.locator('#fiber-stop').click();
  assert.equal(await page.locator('.fiber-handle').count(),0);
  const labels=page.locator('#map .odp-marker-label,#map .onu-marker-label,#map .net-fiber-label');
  assert.equal(await page.locator('#map .net-pin + .odp-marker-label').count(),4);
  assert.equal(await page.locator('#map .net-fiber-label').innerText(),'Jalur 1');
  for(const on of [false,true]){
    await page.locator('#pillLabels').click();
    assert.equal(await page.locator('#pillLabels').getAttribute('aria-pressed'),String(on));
    assert(await labels.evaluateAll((els,on)=>els.every(el=>(getComputedStyle(el).display!=='none')===on),on));
    assert.equal(await page.locator('#map .net-pin:visible').count(),4);
  }
  // Wait for the map's deferred initial fit and Leaflet popup transitions.
  await page.waitForFunction(()=>performance.now()>1100);
  await page.evaluate(()=>{
    window.eventsSeen=[];
    for(const type of ['mousedown','mouseup','click'])document.addEventListener(type,e=>eventsSeen.push([type,e.target.className]),true);
    map.on('popupopen popupclose click',e=>eventsSeen.push(e.type));
    networkLayers[0].on('click',()=>eventsSeen.push('marker click'));
  });
  for(const point of sample.points){
    await page.waitForSelector('#map [data-net-detail]',{state:'detached',timeout:3000});
    await page.evaluate(xy=>{map.stop();map.setView(xy,16,{animate:false});},point.xy);
    await page.locator('#map .odp-marker-node').filter({hasText:point.name}).click({timeout:5000});
    const actions=page.locator('#map .popup-actions');
    await page.locator('#map [data-net-detail]').waitFor({state:'visible',timeout:3000}).catch(async err=>{
      console.log(point.name,JSON.stringify(await page.evaluate(()=>[eventsSeen,networkLayers[0].getPopup()?.getContent(),map.getCenter(),map.getZoom()])));
      console.log(errors.join('\n').slice(-1400));
      throw err;
    });
    assert.equal(await actions.locator('[data-edit],[data-odp-id]').count(),1);
    await actions.locator('[data-net-detail]').click({timeout:5000});
    const detail=await page.locator('#net-body').innerText({timeout:4000});
    assert(detail.includes(point.name));
    assert(!await page.locator('#net-save').isVisible());
    if(point.kind==='odc')assert.match(detail,/1:2 · Sisa 1 port[^]*Jalur 1/);
    if(point.kind==='odp')assert.match(detail,/1:8 · Sisa 7 port[^]*Jalur 1/);
    await page.locator('#net-close').click();
  }
  await page.waitForSelector('#map [data-net-detail]',{state:'detached',timeout:3000});
  await page.evaluate(()=>window.focusNetwork('l'+JSON.parse(document.getElementById('net-data').textContent).fibers[0].id));
  await page.locator('#map [data-net-detail]').click({timeout:5000});
  assert.match(await page.locator('#net-body').innerText(),/Jalur 1[^]*3 titik/);
  await page.locator('#net-close').click();
  page.off('pageerror',recordError);
  console.log('PASS map details, splitter usage, Fiberline and global label switch');
  for (const kind of ['server','pop','closure','odc']){
    const link=page.locator('#'+kind+'-tab .gps-link').first();
    assert.equal(await link.getAttribute('target'),'_blank');
    const url=new URL(await link.getAttribute('href'));
    assert.equal(url.hostname,'www.google.com');
    assert.equal(url.searchParams.get('query'),sample.points.find(p=>p.kind===kind).xy.join(','));
  }
  assert.deepEqual(await page.locator('.data-tabs-nav [data-kind]').evaluateAll(ns=>ns.map(n=>n.dataset.kind)),['server','pop','closure','odc','odp','customer']);
  assert.match(await page.locator('#customersTableBody').innerText(),/1:8 · Sisa 7 port/);
  assert.equal(await page.locator('.topbar [onclick*="addOdpModal"]').count(),0);
  assert.equal(await page.locator('#odp-tab [onclick*="addOdpModal"]').count(),1);
  for(const id of [noGps,badGps]){
    const row=page.locator('#customersTableBody tr[data-id="'+id+'"]');
    assert.match(await row.innerText(),/Belum ada GPS/);
    assert.equal(await row.locator('.gps-link').count(),0);
  }
  const gps=page.locator('#customersTableBody tr[data-id="'+cid+'"] .gps-link');
  const context=page.context();
  const pattern='https://www.google.com/maps/search/**';
  const intercept=route=>route.fulfill({status:200,contentType:'text/html',body:'Map test'}); 
  await context.route(pattern,intercept);
  try{
    const [popup]=await Promise.all([page.waitForEvent('popup'),gps.click()]);
    await popup.waitForURL(pattern,{waitUntil:'domcontentloaded',timeout:6000});
    const target=new URL(popup.url());
    assert.equal(target.origin+target.pathname,'https://www.google.com/maps/search/');
    assert.equal(target.searchParams.get('api'),'1');
    assert.equal(target.searchParams.get('query'),'-6.1234567,106.7654321');
    assert.equal(await popup.evaluate(()=>window.opener===null),true);
    await popup.close();
    console.log('PASS customer GPS popup with full precision, missing coordinates and ODP controls');
  }finally{await context.unroute(pattern,intercept);}
  await page.locator('[data-kind="odc"]').click();
  assert.match(await page.locator('#odc-tab').innerText(),/1:2 · Sisa 1 port/);
  await page.locator('[data-add="odc"]').click();
  assert.equal(await page.locator('#net-form option').count(),4);
  assert(await page.locator('#net-preview img.leaflet-tile').first().getAttribute('src').then(src=>src.includes('lyrs=y')));
  assert.equal(await page.locator('#net-preview .leaflet-control-layers-base input').count(),2);
  const lat=page.locator('#net-form [name=xy0]');
  const initial=await lat.inputValue();
  assert(initial);
  await page.locator('#net-preview').click({position:{x:95,y:68}});
  assert.notEqual(await lat.inputValue(),initial);
  await page.locator('#net-close').click();
  const viewport=page.viewportSize();
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:850});
    const issues=await page.evaluate(()=>{
      const errors=[];
      for(const tab of document.querySelectorAll('.data-tabs-nav [data-kind]')){
        tab.click();
        const table=document.querySelector('.tab-content.active .data-table');
        const headers=table.tHead.rows[0].cells;
        const cells=table.tBodies[0].rows[0].cells;
        if(headers.length!==cells.length)throw Error('Kolom '+tab.dataset.kind);
        const name=cells[0].firstElementChild;
        const saved=name.innerHTML;
        name.textContent='JaringanPelanggan'.repeat(7);
        if(table.parentElement.getBoundingClientRect().right>innerWidth+1)errors.push(tab.dataset.kind+' wrapper');
        for(const [i,cell] of Array.from(cells).entries()){
          const h=headers[i],head=getComputedStyle(h),body=getComputedStyle(cell);
          if(head.textAlign!==body.textAlign || head.paddingLeft!==body.paddingLeft ||
            Math.abs(h.getBoundingClientRect().x-cell.getBoundingClientRect().x)>1 ||
            h.scrollWidth>h.clientWidth+1 || cell.scrollWidth>cell.clientWidth+1)
            errors.push([tab.dataset.kind,h.textContent,cell.scrollWidth,cell.clientWidth,head.textAlign,body.textAlign]);
        }
        const buttons=[...cells[cells.length-1].querySelectorAll('.btn')];
        if(new Set(buttons.map(b=>b.offsetTop)).size>1)errors.push(tab.dataset.kind+' actions');
        name.innerHTML=saved;
      }
      return errors;
    });
    assert.deepEqual(issues,[],JSON.stringify(issues));
  }
  await page.setViewportSize(viewport);
  console.log('PASS six map tables: headers, long names, inline actions, 390 and 1440 px');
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
  await page.route('**/admin/map/network',r=>r.continue());
  await page.locator('#net-new').click();
  await page.locator('#fiber-tools input[name=name]').fill('Peta utama');
  await page.locator('#fiber-tools [name=src]').selectOption({index:1});
  await page.locator('#fiber-tools [name=dst]').selectOption({index:2});
  await Promise.all([page.waitForNavigation(),page.locator('#fiber-tools [type=submit]').click()]);
  const stored=db.prepare("SELECT * FROM network_fibers WHERE name='Peta utama'").get();
  assert(stored.src && stored.dst && stored.src!==stored.dst);
  db.prepare("DELETE FROM network_fibers WHERE name='Peta utama'").run();
  await visit('/admin/olts');
  await checkTheme('.olt-selector-container');
  console.log('PASS inline fiber editor and save, satellite picker, Maps coordinates, light and dark OLT and map');
  db.prepare('DELETE FROM customers WHERE id IN (?,?,?)').run(cid,noGps,badGps);
  db.prepare('DELETE FROM odps WHERE id=?').run(box.id);
  db.exec('DELETE FROM network_points');
  console.log('PASS map tabs, splitter availability, capacity rollback, KMZ roundtrip, auth and KML import');
};
