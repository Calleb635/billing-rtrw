'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const {points,fibers}=JSON.parse($('net-data').textContent);
  const clients=JSON.parse($('customers-data').textContent);
  const token=$('net-tools').dataset.token;
  const dialog=$('net-editor'), body=$('net-body'), form=$('net-form'), save=$('net-save');
  const lookup=new Map(points.map(p=>[p.key,p]));
  const colors={server:'#3156dc',pop:'#147598',closure:'#8051b8',odc:'#008579',customer:'#495a73'};
  const names={server:'Server',pop:'POP',closure:'Closure',odc:'ODC',odp:'ODP',customer:'Pelanggan'};
  const icons={server:'server',pop:'broadcast-pin',closure:'diagram-2',odc:'hdd-rack',customer:'person'};
  const layers=new Map();
  const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const button=(label,key,value)=>'<button type="button" class="btn btn-g btn-sm" data-'+key+'="'+esc(value)+'">'+label+'</button>';
  const hasMap=typeof window.L!=='undefined' && !!$('map')._leaflet_id;
  if(hasMap) {
    for(const p of points){
      if(p.kind==='odp') continue;
      const icon=L.divIcon({className:'',html:'<span class="net-pin" style="background:'+colors[p.kind]+'"><i class="bi bi-'+icons[p.kind]+'"></i></span>',iconSize:[30,30]});
      const free=p.capacity?' · 1:'+p.capacity+' · Sisa '+Math.max(0,p.capacity-p.used)+' port':'';
      const marker=L.marker(p.xy,{icon}).addTo(map).bindTooltip(esc(p.name),{direction:'top',offset:[0,-13]});
      marker.bindPopup('<strong>'+esc(p.name)+'</strong><br>'+names[p.kind]+free+'<br>'+esc(p.note)+(token?'<br>'+button('Edit','edit',p.key):''));
      layers.set(p.key,marker);
    }
    for(const l of fibers){
      const path=L.polyline(l.path,{color:'#007583',weight:6,opacity:.8}).addTo(map);
      L.polyline(l.path,{color:'#86ffea',weight:3,dashArray:'8 16',className:'net-flow',interactive:false}).addTo(map);
      path.bindPopup('<strong>'+esc(l.name)+'</strong><br>'+routeName(l)+(token?'<br>'+button('Edit','line',l.id):''));
      layers.set('l'+l.id,path);
    }
    window.networkLayers=[...layers.values()];
  }
  const searchable=[
    ...points.filter(p=>p.kind!=='odp').map(p=>({...p,category:names[p.kind],description:p.note})),
    ...fibers.map(l=>({name:l.name,key:'l'+l.id,category:'Fiberline'}))
  ];
  window.searchNetwork=q=>searchable.filter(o=>[o.name,o.description,o.category].join(' ').toLowerCase().includes(q)).map(data=>({data,type:'network'}));
  window.focusNetwork=key=>{
    const layer=layers.get(key);
    if(!layer)return;
    dialog.close();$('map').scrollIntoView({block:'center'});
    if(layer.getBounds)map.fitBounds(layer.getBounds(),{maxZoom:18});else map.setView(layer.getLatLng(),18);
    layer.openPopup();
  };
  const active=sessionStorage.getItem('network-tab');
  if(active && names[active]) document.querySelector('.data-tabs-nav [data-kind="'+active+'"]')?.click();

  let preview, submit;
  function closeMap(){if(preview) preview.remove();preview=null;}
  dialog.addEventListener('close',closeMap);
  $('net-close').onclick=()=>dialog.close();
  function open(title,content,fn){
    closeMap(); $('net-title').textContent=title; body.innerHTML=content; $('net-error').textContent='';
    submit=fn;save.hidden=!fn;save.style.display=fn?'':'none';save.disabled=false;save.textContent='Simpan';
    if(!dialog.open) dialog.showModal();
  }
  function mini(xy){
    if(!hasMap){$('net-preview').textContent='Peta belum termuat. Masukkan koordinat secara manual.';return null;}
    preview=L.map('net-preview').setView(xy||map.getCenter(),xy?17:map.getZoom());
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(preview);
    return preview;
  }
  async function send(data){
    const payload=new FormData();
    payload.set('network',JSON.stringify(data));
    const response=await fetch('/admin/map/network',{method:'POST',headers:{'X-Map-Token':token},body:payload});
    if(!response.headers.get('content-type')?.includes('application/json')) throw Error('Muat ulang halaman dan periksa sesi admin.');
    const result=await response.json();
    if(!response.ok) throw Error(result.error||'Gagal menyimpan');
    sessionStorage.setItem('network-tab',document.querySelector('.data-tabs-nav .active')?.dataset.kind||'customer');
    if(data.action==='import') alert(result.saved+' objek ditambahkan, '+result.skipped+' duplikat dilewati.');
    location.reload();
  }
  form.onsubmit=async e=>{
    e.preventDefault(); if(!submit || save.disabled)return;
    save.disabled=true;
    try{await submit(new FormData(form));}
    catch(err){$('net-error').textContent=err.message;save.disabled=false;}
  };
  const nameField=name=>'<label>Nama<input class="fc" name="name" maxlength="180" required value="'+esc(name)+'"></label>';
  const splitter=n=>'<label>Splitter<select name="capacity" class="fs">'+[2,4,8,16].map(i=>'<option value="'+i+'" '+(i===n?'selected':'')+'>1:'+i+'</option>').join('')+'</select></label>';
  function editPoint(kind,p={}){
    open((p.key?'Edit ':'Tambah ')+names[kind],nameField(p.name)+(kind==='odc'?splitter(p.capacity||8):'')+
      '<p>Klik pada peta untuk memilih posisi atau isi koordinat.</p><div id="net-preview"></div>'+
      ['Latitude','Longitude'].map((label,i)=>'<label>'+label+'<input class="fc" type="number" name="xy'+i+'" step="any" required value="'+esc(p.xy?.[i])+'"></label>').join('')+
      '<label>Keterangan<textarea class="fc" name="note" maxlength="1000">'+esc(p.note)+'</textarea></label>',
      fd=>send({points:[{key:p.key,kind,name:fd.get('name'),capacity:fd.get('capacity'),xy:[fd.get('xy0'),fd.get('xy1')],note:fd.get('note')}]}));
    if(!mini(p.xy)) return;
    let pin=p.xy?L.marker(p.xy).addTo(preview):null;
    preview.on('click',e=>{
      if(pin)pin.remove();pin=L.marker(e.latlng).addTo(preview);
      form.elements.xy0.value=e.latlng.lat.toFixed(7);form.elements.xy1.value=e.latlng.lng.toFixed(7);
    });
  }
  function routeName(l){
    return l.src?esc(lookup.get(l.src)?.name)+' → '+esc(lookup.get(l.dst)?.name):'Jalur bebas';
  }
  function lines(){
    open('Fiberline',fibers.map(l=>'<div class="net-row"><strong>'+esc(l.name)+'</strong> · '+routeName(l)+
      '<div class="net-actions">'+button('Lokasi','focus','l'+l.id)+(token?button('Edit','line',l.id)+button('Hapus','remove','l'+l.id):'')+'</div></div>').join('')||'Belum ada Fiberline.',null);
  }
  function editLine(line={}){
    function select(field,label){
      return '<label>'+label+'<select class="fs" name="'+field+'"><option value="">Jalur bebas</option>'+points.filter(p=>field==='dst'||!['customer','odp'].includes(p.kind)).map(p=>
        '<option value="'+p.key+'" '+(line[field]===p.key?'selected':'')+'>'+names[p.kind]+' · '+esc(p.name)+(field==='src'&&p.capacity?' · Sisa '+Math.max(0,p.capacity-p.used):'')+'</option>').join('')+'</select></label>';
    }
    let bends=line.src?line.path.slice(1,-1):[...(line.path||[])];
    const src=()=>lookup.get(form.elements.src.value),dst=()=>lookup.get(form.elements.dst.value);
    const path=()=>[src()?.xy,...bends,dst()?.xy].filter(Boolean);
    open('Fiberline',nameField(line.name)+select('src','Dari')+select('dst','Ke')+
      '<p>Pilih kedua ujung. Klik peta untuk menambah belokan. Jalur bebas perlu minimal dua titik dan tidak memakai port.</p><div id="net-preview"></div>'+
      '<div class="net-actions"><button type="button" class="btn btn-g" id="net-undo">Urungkan titik</button><button type="button" class="btn btn-g" id="net-clear">Bersihkan</button></div>',
      fd=>send({fibers:[{id:line.id,name:fd.get('name'),src:src()?.key,dst:dst()?.key,path:path()}]}));
    if(!mini())return;
    let drawing=L.layerGroup().addTo(preview);
    function render(fit){
      drawing.clearLayers();
      const coords=path();
      for(const p of [src(),dst()].filter(Boolean)) L.marker(p.xy).bindTooltip(esc(p.name)).addTo(drawing);
      if(coords.length) {
        const stroke=L.polyline(coords,{color:'#008579',weight:4}).addTo(drawing);
        if(fit)preview.fitBounds(stroke.getBounds(),{maxZoom:17,padding:[24,24]});
      }
    }
    form.elements.src.onchange=form.elements.dst.onchange=()=>render(true);
    preview.on('click',e=>{bends.push([e.latlng.lat,e.latlng.lng]);render(false);});
    $('net-undo').onclick=()=>{bends.pop();render(false);};
    $('net-clear').onclick=()=>{bends=[];render(false);};
    render(true);
  }
  document.addEventListener('click',async e=>{
    const b=e.target.closest('button'); if(!b)return;
    const {add,edit,line,remove,focus}=b.dataset;
    if(focus)window.focusNetwork(focus);
    if(!token)return;
    if(add)editPoint(add);
    if(edit)editPoint(lookup.get(edit).kind,lookup.get(edit));
    if(line)editLine(fibers.find(l=>l.id===Number(line)));
    if(remove && confirm('Hapus objek peta ini?'))try{await send({action:'delete',remove});}catch(err){alert(err.message);}
  });
  $('net-lines').onclick=lines;
  if(!token)return;
  $('net-new').onclick=()=>editLine();
  $('net-export').onclick=()=>{
    open('Ekspor KMZ','<p>Ekspor titik jaringan dan Fiberline. Penanda pelanggan hasil impor ikut diekspor.</p><label><span><input type="checkbox" name="clients"> Sertakan nama, lokasi dan jalur pelanggan billing</span></label>',fd=>{
      const pins=[...points],paths=[...fibers];
      if(fd.has('clients'))for(const c of clients){
        if(!c.lat||!c.lng||!Number.isFinite(+c.lat)||!Number.isFinite(+c.lng))continue;
        const xy=[+c.lat,+c.lng];
        pins.push({kind:'customer',name:c.name,xy,key:'c'+c.id});
        const box=lookup.get('o'+c.odp_id);
        if(box){
          let path;
          try{path=JSON.parse(c.cable_path);}catch{}
          paths.push({name:'Drop '+c.name,drop:'c'+c.id,path:Array.isArray(path)&&path.length>1?path:[xy,box.xy]});
        }
      }
      const a=document.createElement('a');a.href=URL.createObjectURL(NetworkKMZ.write(pins,paths));a.download='peta-jaringan.kmz';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);dialog.close();
    });
    save.textContent='Unduh KMZ';
  };
  $('net-import').onclick=()=>{
    let parsed,revision=0;
    open('Impor KMZ','<input type="file" name="file" accept=".kmz,.kml" required><label>Jenis titik tanpa kategori<select class="fs" name="fallback">'+Object.entries(names).map(([k,v])=>'<option value="'+k+'" '+(k==='odp'?'selected':'')+'>'+v+'</option>').join('')+'</select></label>'+splitter(8)+
      '<p>Jenis dikenali dari nama atau folder. Splitter dipakai untuk ODP dan ODC tanpa kapasitas. Titik pelanggan hanya penanda, tanpa akun atau tagihan.</p><div id="net-summary"></div>',
      ()=>{if(!parsed)throw Error('Pilih file');return send({...parsed,action:'import'});});
    save.disabled=true;save.textContent='Impor ke peta';
    const parse=async()=>{
      const seq=++revision;
      parsed=null;save.disabled=true;$('net-error').textContent='';$('net-summary').textContent='';
      try{
        const file=form.elements.file.files[0];if(!file)return;
        const data=await NetworkKMZ.read(file,form.elements.fallback.value,+form.elements.capacity.value);
        if(seq!==revision || !$('net-summary'))return;
        const same=new Set(data.points.filter(p=>p.kind==='customer' && clients.some(c=>c.name===p.name && c.lat && c.lng && +c.lat===p.xy[0] && +c.lng===p.xy[1])).map(p=>p.key).filter(Boolean));
        data.points=data.points.filter(p=>!same.has(p.key));
        data.fibers=data.fibers.filter(l=>!same.has(l.drop));
        $('net-summary').textContent=Object.entries(names).map(([k,v])=>v+' '+data.points.filter(p=>p.kind===k).length).join(' · ')+' · Fiberline '+data.fibers.length+' · Dilewati '+(data.ignored+same.size);
        parsed=data;save.disabled=false;
      }catch(err){if(seq===revision && $('net-summary')) $('net-error').textContent=err.message;}
    };
    for(const key of ['file','fallback','capacity'])form.elements[key].onchange=parse;
  };
})();
