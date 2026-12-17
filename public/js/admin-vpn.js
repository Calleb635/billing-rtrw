'use strict';
(()=>{
  const $=key=>document.getElementById('vpn-'+key);
  const root=$('panel');
  if(!root)return;
  let kind,editing,linking,state,busy=false;
  const value=k=>$(k).value.trim();
  function message(text,error=false){
    $('msg').textContent=text;
    $('msg').classList.toggle('vpn-error',error);
  }
  async function request(action,params={}){
    const response=await fetch('/admin/settings/vpn',{
      method:'POST',headers:{'Content-Type':'application/json','X-VPN-Token':root.dataset.token},
      body:JSON.stringify({kind,action,...params}),cache:'no-store'
    });
    if(!response.headers.get('content-type')?.includes('application/json'))
      throw Error('Sesi tidak valid atau permintaan kedaluwarsa. Muat ulang halaman.');
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Gagal mengubah VPN.');
    return data;
  }
  function clear(){
    editing=linking=null;
    $('name').value=$('key').value=$('user').value=$('pass').value=$('output').value='';
    $('title').textContent='Tambah site';
    $('link').hidden=$('result').hidden=true;
  }
  function output(title,text){
    $('output-title').textContent=title;
    $('output').value=text;
    $('result').hidden=false;
    $('result').scrollIntoView({block:'nearest'});
  }
  function bytes(n){
    return n>=1048576?(n/1048576).toFixed(2)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
  }
  function render(data){
    state=data;
    clear();
    $('config').hidden=false;
    $('sites').hidden=!data.enabled;
    $('status').textContent=data.running?'Berjalan':data.enabled?'Perlu diperiksa':'Nonaktif';
    $('status').classList.toggle('vpn-on',data.running);
    $('host').value=data.endpoint;
    $('prefix').value=data.prefix;
    $('prefix').disabled=data.enabled||data.peers.length>0;
    $('public').value=data.publicPort;
    $('port').value=data.port;
    $('keep').value=data.keepalive;
    root.querySelector('[data-do=stop]').hidden=!data.enabled;
    const total=k=>data.peers.reduce((n,p)=>n+(p[k]||0),0);
    const online=data.peers.filter(p=>p.online).length;
    $('stats').textContent='Server '+data.server+' · '+online+'/'+data.peers.length+' online · RX '+bytes(total('rx'))+' · TX '+bytes(total('tx'));
    $('list').replaceChildren();
    for(const p of data.peers){
      const box=document.createElement('div');
      box.className='vpn-box';
      const label=document.createElement('strong');
      label.textContent=p.name+' · '+p.ip;
      const status=document.createElement('small');
      status.textContent=(!p.enabled?'Nonaktif':p.online?'Online':'Offline')+' · RX '+bytes(p.rx||0)+' · TX '+bytes(p.tx||0)+
        (kind==='wg'?' · Handshake '+(p.last?new Date(p.last*1000).toLocaleString('id-ID'):'—'):'')+
        (p.router?' · Router #'+p.router:'')+(p.nas?' · NAS #'+p.nas:'');
      const row=document.createElement('div');
      row.className='vpn-row';
      const button=(action,text)=>{
        const b=document.createElement('button');
        b.type='button';b.className='btn btn-g btn-sm';b.dataset.do=action;b.dataset.id=p.id;b.textContent=text;
        row.append(b);
      };
      if(p.enabled){
        button('script','Script site');
        if(p.nas)button('nas','Script RADIUS');
        if(!p.router||!p.nas)button('connect','Router / NAS');
        if(p.router)button('test','Tes API');
      }
      button('edit','Edit');
      button('toggle',p.enabled?'Nonaktifkan':'Aktifkan');
      button('delete','Hapus');
      box.append(label,status,row);
      $('list').append(box);
    }
  }
  function nat(){
    const ip=value('lan'),wan=value('wan');
    if(!/^[\w.-]{1,64}$/.test(wan)||ip.split('.').length!==4||ip.split('.').some(o=>!/^(0|[1-9]\d{0,2})$/.test(o)||+o>255))
      throw Error('Isi IP LAN dan interface WAN yang valid.');
    const ports=kind==='wg'?[[+value('public'),+value('port')]]:[[500,500],[4500,4500]];
    if(!ports.flat().every(n=>Number.isInteger(n)&&n>0&&n<=65535))throw Error('Port tidak valid.');
    output('MikroTik pusat · DST-NAT',ports.map(([a,b])=>'/ip firewall nat add chain=dstnat in-interface="'+wan+'" dst-address-type=local protocol=udp dst-port='+a+' action=dst-nat to-addresses='+ip+' to-ports='+b+' comment="Billing '+kind+'"').join('\n'));
  }
  root.addEventListener('keydown',e=>{if(e.key==='Enter' && e.target.tagName==='INPUT')e.preventDefault();});
  window.addEventListener('pagehide',clear);
  root.addEventListener('click',async ev=>{
    const b=ev.target.closest('button');
    if(!b||busy)return;
    let action=b.dataset.do;
    const id=b.dataset.id,p=state?.peers.find(item=>item.id===id);
    try{
      if(b.dataset.kind){
        kind=b.dataset.kind;
        state=null;
        clear();
        $('config').hidden=$('sites').hidden=true;
        $('work').hidden=false;
        $('status').textContent='Memeriksa…';
        root.querySelectorAll('[data-kind]').forEach(t=>t.setAttribute('aria-pressed',String(t===b)));
        root.querySelectorAll('[data-wg]').forEach(t=>t.hidden=kind!=='wg');
        root.querySelectorAll('[data-l2]').forEach(t=>t.hidden=kind!=='l2tp');
        action='status';
      }
      if(action==='nat')return nat();
      if(action==='clear'||action==='hide')return clear();
      if(action==='copy'){
        $('output').select();
        if(navigator.clipboard)await navigator.clipboard.writeText($('output').value);
        else if(!document.execCommand('copy'))throw Error('Salin teks yang sudah dipilih secara manual.');
        return message('Script disalin.');
      }
      if(action==='edit'){
        clear();editing=id;
        $('title').textContent='Edit site';
        $('name').value=p.name;$('key').value=p.key||'';$('name').focus();return;
      }
      if(action==='connect'){
        clear();linking=id;
        $('link-name').textContent=p.name+' · '+p.ip;
        $('api').disabled=!!p.router;$('api').checked=!p.router;
        $('radius').disabled=!!p.nas;$('radius').checked=false;
        $('link').hidden=false;$('link').scrollIntoView({block:'nearest'});return;
      }
      let args={id};
      if(action==='configure'||action==='stop'){
        const enabled=action==='configure';
        if(!confirm(enabled?'Pasang atau terapkan layanan VPN ini di Ubuntu?':'Putuskan seluruh site pada layanan VPN ini?'))return;
        args={enabled,endpoint:value('host'),prefix:value('prefix'),port:+value('port'),publicPort:+value('public'),keepalive:+value('keep')};
        action='configure';
      }else if(action==='save'){
        action=editing?'edit':'add';
        args={id:editing,name:value('name'),key:value('key')};
      }else if(action==='link'){
        args={id:linking,api:$('api').checked,radius:$('radius').checked,user:value('user'),password:$('pass').value,apiPort:+value('api-port')};
        $('pass').value='';
      }else if(['delete','toggle'].includes(action)&&!confirm(b.textContent+' site '+p.name+'?'))return;
      busy=true;
      root.setAttribute('aria-busy','true');
      message(action==='configure'?'Menyiapkan VPN. Instalasi paket pertama bisa memerlukan beberapa menit.':'Memproses…');
      const result=await request(action==='nas'?'script':action,args);
      if(action==='script'||action==='nas'){
        output(p.name+' · '+b.textContent,action==='nas'?result.radius||'NAS dikelola terpisah. Periksa menu RADIUS.':result.script);
      }else if(action!=='test')render(result);
      message(result.message||(action==='status'?'Status diperbarui. Gunakan Segarkan setelah menghubungkan site.':'Selesai.'));
    }catch(err){
      if(!state)$('status').textContent='Belum siap';
      message(err.message,true);
      $('msg').scrollIntoView({block:'nearest'});
    }finally{
      busy=false;
      root.removeAttribute('aria-busy');
    }
  });
})();
