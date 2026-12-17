'use strict';
const {execFile}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const db=require('../config/database');
const mikrotik=require('./mikrotikService');
const helper='/usr/local/sbin/billing-vpn';
const fail=message=>{throw new Error(message);};

function control(input){
  return new Promise((resolve,reject)=>{
    const root=process.getuid?.()===0;
    const child=execFile(root?helper:'/usr/bin/sudo',root?[]:['-n',helper],
      {timeout:660000,maxBuffer:512*1024},(err,out)=>{
        if(err)return reject(new Error('Pengelola VPN belum siap. Jalankan sudo bash scripts/install-vpn.sh dari direktori billing sebagai pengguna PM2.'));
        try{
          const data=JSON.parse(out);
          if(data.error)return reject(new Error(data.error));
          resolve(data);
        }catch{reject(new Error('Respons pengelola VPN tidak valid.'));}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(input));
  });
}

function linked(ip){
  return {
    router:db.prepare('SELECT id FROM routers WHERE host=?').get(ip)?.id,
    nas:db.prepare('SELECT id FROM radius_nas WHERE nasname=?').get(ip)?.id
  };
}

function register(p,req){
  const {router,nas}=linked(p.ip);
  const tag='VPN '+req.kind+' '+p.id;
  if(req.api && !router){
    if(!req.user?.trim() || !req.password || !Number.isInteger(req.apiPort) || req.apiPort<1 || req.apiPort>65535)
      fail('Lengkapi akun API dan port MikroTik.');
    mikrotik.createRouter({name:p.name,host:p.ip,port:req.apiPort,user:req.user.trim(),password:req.password,description:tag});
  }
  if(req.radius && !nas){
    db.prepare('INSERT INTO radius_nas(nasname,shortname,secret,description,is_active) VALUES(?,?,?,?,1)')
      .run(p.ip,p.name,randomBytes(24).toString('hex'),tag);
  }
}

function script(kind,s,p,keys){
  const label='billing-'+p.id;
  const lines=kind==='wg'?[
    '/interface wireguard peers add interface=wg-billing public-key="'+s.public+'" endpoint-address='+s.endpoint+' endpoint-port='+s.publicPort+' allowed-address='+s.server+'/32 persistent-keepalive='+s.keepalive+'s comment='+label,
    '/ip address add address='+p.ip+'/32 network='+s.server+' interface=wg-billing comment='+label
  ]:[
    '/interface l2tp-client add name=l2tp-billing connect-to='+s.endpoint+' user=site'+p.id+' password="'+keys.password+'" use-ipsec=yes ipsec-secret="'+keys.psk+'" allow=mschap2 add-default-route=no use-peer-dns=no disabled=no'
  ];
  const nas=db.prepare('SELECT secret FROM radius_nas WHERE nasname=? AND description=? AND is_active=1')
    .get(p.ip,'VPN '+kind+' '+p.id);
  const radius=nas?'/radius add service=ppp address='+s.server+' src-address='+p.ip+' secret="'+nas.secret+'" authentication-port=1812 accounting-port=1813 comment='+label+'\n/ppp aaa set use-radius=yes accounting=yes interim-update=1m':'';
  return {script:lines.join('\n'),radius};
}

let busy=false;
async function execute(req){
  if(!req || !['wg','l2tp'].includes(req.kind))fail('Pilih WireGuard atau L2TP.');
  if(busy)fail('Pengelola VPN sedang bekerja. Coba lagi sebentar.');
  busy=true;
  try{
    const {kind,action,id}=req;
    const get=()=>module.exports.control({kind,action:'status'});
    let state=await get();
    const peer=state.peers.find(p=>p.id===id);
    if(!['status','configure','add'].includes(action) && !peer)fail('Site tidak ditemukan.');
    if(action==='script'){
      const data=await module.exports.control({kind,action,id});
      return script(kind,state,peer,data);
    }
    if(action==='link' || action==='test'){
      if(!peer.online)fail('Tunggu tunnel tersambung sebelum mengakses API atau NAS.');
      if(action==='test'){
        const rid=linked(peer.ip).router;
        if(!rid)fail('Hubungkan akun API terlebih dahulu.');
        if(!await mikrotik.checkConnection(rid))fail('API gagal. Periksa akses IP VPN server, port dan akun MikroTik.');
        return {message:'Koneksi API MikroTik berhasil.'};
      }
      if(!req.api && !req.radius)fail('Pilih Router atau NAS.');
      db.transaction(register)(peer,req);
    }else if(['configure','add','edit','delete','toggle'].includes(action)){
      if(action==='delete' && Object.values(linked(peer.ip)).some(Boolean))
        fail('Site masih terhubung dengan Router atau NAS. Nonaktifkan site atau lepas kaitannya dahulu.');
      if(action==='add'){
        const occupied=new Set(state.peers.map(p=>p.ip));
        let i=2;
        while(occupied.has(state.prefix+'.'+i))i++;
        if(Object.values(linked(state.prefix+'.'+i)).some(Boolean))fail('IP VPN sudah digunakan Router/NAS. Periksa konfigurasi lama.');
      }
      const {name,key,enabled,endpoint,prefix,port,publicPort,keepalive}=req;
      state=await module.exports.control({kind,action,id,name,key,enabled,endpoint,prefix,port,publicPort,keepalive});
    }else if(action!=='status')fail('Perintah tidak dikenal.');
    for(const p of state.peers)Object.assign(p,linked(p.ip));
    return state;
  }finally{busy=false;}
}
module.exports={execute,control};
