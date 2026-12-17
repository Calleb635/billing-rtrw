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
    // Keep browser focus scrolling from moving a marker between press and release.
    // Keyboard navigation and Leaflet click/drag events stay available.
    $('map').addEventListener('mousedown',event=>{
      if(event.button===0 && event.target.closest('.leaflet-marker-icon'))event.preventDefault();
    },true);
    for(const p of points){
      if(p.kind==='odp') continue;
      const icon=L.divIcon({className:'',iconSize:[26,26],iconAnchor:[13,13],
        html:'<div class="odp-marker-node"><div class="net-pin" style="background:'+colors[p.kind]+'"><i class="bi bi-'+icons[p.kind]+'"></i></div>'+
          '<div class="odp-marker-label"><span class="odp-marker-name">'+esc(p.name)+'</span></div></div>'});
      const marker=L.marker(p.xy,{icon,title:'',alt:p.name}).addTo(map);
      marker.getElement().setAttribute('aria-label',p.name);
      marker.bindPopup(popup(p.name,pointInfo(p),p.key,button('Edit','edit',p.key)));
      layers.set(p.key,marker);
    }
    for(const l of fibers){
      const path=L.polyline(l.path,{color:'#007583',weight:6,opacity:.8}).addTo(map);
      L.polyline(l.path,{color:'#86ffea',weight:3,dashArray:'8 16',className:'net-flow',interactive:false}).addTo(map);
      path.bindTooltip(esc(l.name),{permanent:true,direction:'center',className:'net-fiber-label',interactive:false});
      path.bindPopup(popup(l.name,routeName(l),'l'+l.id,button('Edit','line',l.id)));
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
    addNetworkBaseLayers(preview);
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
    const pin=L.marker(p.xy||preview.getCenter(),{draggable:true}).addTo(preview);
    function locate({lat,lng}){
      const lon=L.latLng(lat,lng).wrap().lng;
      pin.setLatLng([lat,lon]);
      form.elements.xy0.value=lat.toFixed(7);
      form.elements.xy1.value=lon.toFixed(7);
    }
    if(!p.xy)locate(pin.getLatLng());
    preview.on('click',e=>locate(e.latlng));
    pin.on('dragend',()=>locate(pin.getLatLng()));
    for(const input of [form.elements.xy0,form.elements.xy1]) input.onchange=()=>{
      const xy=[form.elements.xy0.valueAsNumber,form.elements.xy1.valueAsNumber];
      if(Math.abs(xy[0])<=90 && Math.abs(xy[1])<=180) {
        pin.setLatLng(xy);preview.panTo(xy);
      }
    };
  }
  function routeName(l){
    return l.src?esc(lookup.get(l.src)?.name)+' → '+esc(lookup.get(l.dst)?.name):'Jalur bebas';
  }
  function popup(name,info,key,edit){
    return '<div class="popup-content"><h6><strong>'+esc(name)+'</strong></h6>'+info+
      '<div class="popup-actions">'+button('Detail','net-detail',key)+(token?edit:'')+'</div></div>';
  }
  function pointInfo(p){
    const gps=p.xy.join(',');
    const ports=p.capacity?'<div class="net-ports">Splitter 1:'+p.capacity+' · Sisa '+Math.max(0,p.capacity-p.used)+' port</div>':'';
    return '<strong>'+names[p.kind]+'</strong>'+ports+'<div>'+esc(p.note||'—')+'</div>'+
      '<a target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(gps)+'">'+esc(p.xy.join(', '))+'</a>';
  }
  function details(key){
    const p=lookup.get(key);
    map.closePopup();
    if(!p){
      const l=fibers.find(item=>'l'+item.id===key);
      if(!l)return;
      const meters=l.path.slice(1).reduce((sum,to,i)=>sum+map.distance(l.path[i],to),0);
      open('Detail Fiberline','<strong>'+esc(l.name)+'</strong>'+routeName(l)+
        '<p>'+l.path.length+' titik · '+Math.round(meters).toLocaleString('id-ID')+' m</p>',null);
      return;
    }
    const links=fibers.filter(l=>l.src===key||l.dst===key);
    open('Detail '+names[p.kind],'<strong>'+esc(p.name)+'</strong><div>'+pointInfo(p)+'</div>'+
      '<strong>Fiberline ('+links.length+')</strong>'+links.map(l=>
        '<div class="net-row"><div>'+esc(l.name)+'<br>'+routeName(l)+'</div>'+button('Lokasi','focus','l'+l.id)+'</div>').join(''),null);
  }
  function lines(){
    open('Fiberline',fibers.map(l=>'<div class="net-row"><strong>'+esc(l.name)+'</strong> · '+routeName(l)+
      '<div class="net-actions">'+button('Lokasi','focus','l'+l.id)+(token?button('Edit','line',l.id)+button('Hapus','remove','l'+l.id):'')+'</div></div>').join('')||'Belum ada Fiberline.',null);
  }
  let stopLine=null;
  function editLine(line={}){
    if(!hasMap)return alert('Peta belum siap. Muat ulang halaman.');
    if(stopLine)return $('fiber-tools').scrollIntoView({block:'start'});
    dialog.close();
    map.closePopup();
    const panel=$('fiber-tools');
    const canvas=map.getContainer();
    function select(field,label){
      return '<label>'+label+'<select class="fs" name="'+field+'"><option value="">Jalur bebas</option>'+points.filter(p=>field==='dst'||!['customer','odp'].includes(p.kind)).map(p=>
        '<option value="'+p.key+'" '+(line[field]===p.key?'selected':'')+'>'+names[p.kind]+' · '+esc(p.name)+(field==='src'&&p.capacity?' · Sisa '+Math.max(0,p.capacity-p.used):'')+'</option>').join('')+'</select></label>';
    }
    let bends=line.src?line.path.slice(1,-1):[...(line.path||[])];
    panel.innerHTML='<div class="fiber-fields">'+nameField(line.name)+select('src','Dari')+select('dst','Ke')+'</div>'+
      '<div class="net-actions"><button type="button" class="btn btn-g btn-sm" id="net-undo">Urungkan titik</button>'+
      '<button type="button" class="btn btn-g btn-sm" id="net-clear">Bersihkan</button><output id="fiber-length"></output>'+
      '<button type="button" class="btn btn-g btn-sm" id="fiber-stop">Batal</button><button type="submit" class="btn btn-p btn-sm">Simpan jalur</button></div>'+
      '<p>Pilih dua marker atau gambar bebas. Klik peta untuk menambah titik, geser bulatan untuk mengoreksi.</p><div role="alert" id="fiber-alert"></div>';
    panel.hidden=false;
    $('net-tools').hidden=true;
    canvas.classList.add('fiber-drawing');
    const {src,dst}=panel.elements;
    const path=()=>[lookup.get(src.value)?.xy,...bends,lookup.get(dst.value)?.xy].filter(Boolean);
    const drawing=L.layerGroup().addTo(map);
    const error=$('fiber-alert');
    const undo=[];
    function remember(){undo.push({src:src.value,dst:dst.value,bends:[...bends]});if(undo.length>60)undo.shift();}
    function render(fit=false){
      drawing.clearLayers();error.textContent='';
      const coords=path();
      const stroke=L.polyline(coords,{color:'#ffc531',weight:5,interactive:false,className:'fiber-draft'}).addTo(drawing);
      let meters=0;
      for(let i=1;i<coords.length;i++)meters+=map.distance(coords[i-1],coords[i]);
      $('fiber-length').textContent=coords.length+' titik · '+(meters>=1000?(meters/1000).toFixed(2)+' km':Math.round(meters)+' m');
      for(const field of [src,dst]){
        const point=lookup.get(field.value);
        if(point)L.circleMarker(point.xy,{radius:20,weight:3,color:'#ffca40',fill:false,interactive:false}).addTo(drawing);
      }
      bends.forEach((xy,i)=>{
        const pin=L.marker(xy,{draggable:true,icon:L.divIcon({className:'fiber-handle',iconSize:[15,15]}),zIndexOffset:900}).addTo(drawing);
        pin.on('dragstart',remember);
        pin.on('drag',()=>{const v=pin.getLatLng().wrap();bends[i]=[v.lat,v.lng];stroke.setLatLngs(path());});
        pin.on('dragend',()=>render());
      });
      if(fit && coords.length>1)map.fitBounds(stroke.getBounds(),{maxZoom:18,padding:[32,32]});
      else if(fit && coords.length)map.panTo(coords[0]);
    }
    function place(e){
      const ll=e.latlng.wrap();remember();bends.push([ll.lat,ll.lng]);render();
    }
    function choose(e){
      const el=e.target.closest('.leaflet-marker-icon');
      if(!el || el.classList.contains('fiber-handle'))return;
      e.stopPropagation();
      const point=points.find(p=>(p.kind==='odp'?odpMap[p.key.slice(1)]?.marker:layers.get(p.key))?.getElement()===el);
      if(!point){error.textContent='Untuk pelanggan billing, gunakan Gambar Jalur pada marker pelanggan.';return;}
      if(!src.value && ['customer','odp'].includes(point.kind)){error.textContent='Pilih Server, POP, Closure atau ODC sebagai titik awal.';return;}
      if(src.value===point.key){error.textContent='Pilih titik akhir yang berbeda.';return;}
      remember();
      if(!src.value)src.value=point.key;else dst.value=point.key;
      render();
    }
    function escape(e){if(e.key==='Escape' && !dialog.open)stopLine?.();}
    stopLine=()=>{
      map.off('click',place);canvas.removeEventListener('click',choose,true);
      document.removeEventListener('keydown',escape);
      canvas.classList.remove('fiber-drawing');
      drawing.remove();panel.hidden=true;panel.replaceChildren();panel.onsubmit=null;
      $('net-tools').hidden=false;stopLine=null;
    };
    $('fiber-stop').onclick=stopLine;
    $('net-clear').onclick=()=>{remember();bends=[];src.value=dst.value='';render();};
    $('net-undo').onclick=()=>{
      const old=undo.pop();
      if(old){src.value=old.src;dst.value=old.dst;bends=old.bends;}else bends.pop();
      render();
    };
    src.onchange=dst.onchange=()=>render(true);
    map.on('click',place);canvas.addEventListener('click',choose,true);
    document.addEventListener('keydown',escape);
    panel.onsubmit=async e=>{
      e.preventDefault();
      if(Boolean(src.value)!==Boolean(dst.value))return error.textContent='Pilih kedua ujung atau gunakan jalur bebas.';
      if(path().length<2 || !path().some(x=>map.distance(x,path()[0])>0))return error.textContent='Pilih minimal dua titik berbeda.';
      const button=panel.querySelector('[type=submit]');
      if(button.disabled)return;
      button.disabled=true;
      try{await send({fibers:[{id:line.id,name:panel.elements.namedItem('name').value,src:src.value,dst:dst.value,path:path()}]});}
      catch(err){error.textContent=err.message;button.disabled=false;}
    };
    panel.scrollIntoView({block:'start'});
    map.invalidateSize();render(true);
  }
  document.addEventListener('click',async e=>{
    const b=e.target.closest('button'); if(!b)return;
    const {add,edit,line,remove,focus}=b.dataset;
    if(b.dataset.netDetail)return details(b.dataset.netDetail);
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
