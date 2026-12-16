'use strict';
window.NetworkKMZ = (()=>{
  const encoder=new TextEncoder(), decoder=new TextDecoder();
  const MAX=16*1024*1024;
  function check(ok,msg='Berkas KMZ tidak valid') {if(!ok) throw Error(msg);}
  function crc(bytes) {
    let n=-1;
    for(const b of bytes) {
      n^=b;
      for(let i=0;i<8;i++) n=(n>>>1)^((n&1)?0xedb88320:0);
    }
    return (~n)>>>0;
  }
  // One standard ZIP entry. Stored mode also works on non-HTTPS LANs.
  function zip(xml) {
    const data=encoder.encode(xml), name=encoder.encode('doc.kml'), size=data.length, sum=crc(data);
    check(size<=MAX,'KML melebihi 16 MB');
    const center=30+name.length+size,end=center+46+name.length;
    const out=new Uint8Array(end+22), v=new DataView(out.buffer);
    const u16=(p,x)=>v.setUint16(p,x,true),u32=(p,x)=>v.setUint32(p,x,true);
    u32(0,0x04034b50);u32(center,0x02014b50);u16(center+4,20);
    for(const pos of [4,center+6]){
      u16(pos,20);u16(pos+8,33);u32(pos+10,sum);u32(pos+14,size);u32(pos+18,size);u16(pos+22,name.length);
    }
    out.set(name,30);out.set(data,30+name.length);out.set(name,center+46);
    u32(end,0x06054b50);u16(end+8,1);u16(end+10,1);u32(end+12,end-center);u32(end+16,center);
    return new Blob([out],{type:'application/vnd.google-earth.kmz'});
  }
  async function unpack(file) {
    check(file.size<=MAX+65536,'Maksimal 16 MB');
    const buf=await file.arrayBuffer(), v=new DataView(buf), bytes=new Uint8Array(buf);
    if(/\.kml$/i.test(file.name)) return decoder.decode(bytes);
    const u16=p=>v.getUint16(p,true),u32=p=>v.getUint32(p,true);
    let end=bytes.length-22;
    while(end>=0 && end>=bytes.length-65557 && u32(end)!==0x06054b50) end--;
    check(end>=0 && u32(end)===0x06054b50);
    let p=u32(end+16), chosen;
    for(let i=0;i<u16(end+10);i++){
      check(u32(p)===0x02014b50);
      const name=decoder.decode(bytes.subarray(p+46,p+46+u16(p+28)));
      if(/\.kml$/i.test(name) && (!chosen || /^doc\.kml$/i.test(name))) chosen=p;
      p+=46+u16(p+28)+u16(p+30)+u16(p+32);
    }
    check(chosen!==undefined,'Tidak ditemukan KML di arsip');
    p=chosen;
    const local=u32(p+42), size=u32(p+24), method=u16(p+10);
    check(size<=MAX && !(u16(p+8)&1) && [0,8].includes(method) && u32(local)===0x04034b50);
    const start=local+30+u16(local+26)+u16(local+28);
    let data=bytes.subarray(start,start+u32(p+20));
    if(method===8){
      const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      data=new Uint8Array(size);
      let offset=0;
      try {
        while(true){
          const {done,value}=await reader.read();
          if(done) break;
          check(offset+value.length<=size);
          data.set(value,offset); offset+=value.length;
        }
        check(offset===size);
      } finally {await reader.cancel();}
    }
    check(size===data.length && crc(data)===u32(p+16),'Checksum KML tidak cocok');
    return decoder.decode(data);
  }
  const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  function placemark(obj,shape,coords) {
    const fields=['key','kind','capacity','src','dst','drop'].filter(k=>obj[k])
      .map(k=>'<Data name="'+k+'"><value>'+esc(obj[k])+'</value></Data>').join('');
    const pairs=coords.map(([lat,lng])=>lng+','+lat+',0').join(' ');
    return '<Placemark><name>'+esc(obj.name)+'</name><description>'+esc(obj.note||'')+'</description><ExtendedData>'+fields+'</ExtendedData><'+shape+'><coordinates>'+pairs+'</coordinates></'+shape+'></Placemark>';
  }
  function write(points,fibers){
    return zip('<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'+
      points.map(o=>placemark(o,'Point',[o.xy])).join('')+
      fibers.map(o=>placemark(o,'LineString',o.path)).join('')+'</Document></kml>');
  }
  const nodes=(el,name)=>[...el.getElementsByTagNameNS('*',name)];
  const field=(el,name)=>Array.from(el.children).find(c=>c.localName===name)?.textContent.trim()||'';
  async function read(file, fallback='odp',capacity=8){
    const xml=await unpack(file);
    check(!/<!DOCTYPE|<!ENTITY/i.test(xml));
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    check(doc.documentElement.localName==='kml' && !nodes(doc,'parsererror').length,'XML KML tidak valid');
    const points=[], fibers=[];
    let ignored=0;
    for(const pm of nodes(doc,'Placemark')){
      const data=Object.fromEntries(nodes(pm,'Data').map(d=>[d.getAttribute('name'),field(d,'value')]));
      const name=field(pm,'name')||'Titik '+(points.length+fibers.length+1);
      let folder='';
      for(let el=pm.parentElement;el;el=el.parentElement) if(el.localName==='Folder') folder+=' '+field(el,'name');
      const category=(name+' '+folder).match(/(?:^|[^a-z])(server|pop|closure|odc|odp|pelanggan|customer|onu|ont)(?![a-z])/i)?.[1].toLowerCase();
      const kind=data.kind||(['pelanggan','onu','ont'].includes(category)?'customer':category)||fallback;
      const shapes=[...nodes(pm,'Point'),...nodes(pm,'LineString')];
      if(!shapes.length) ignored++;
      for(const shape of shapes){
        const path=field(shape,'coordinates').split(/\s+/).map(pair=>{
          const [x,y]=pair.split(',');
          check(x && y && Math.abs(Number(x))<=180 && Math.abs(Number(y))<=90,'Koordinat salah pada '+name);
          return [Number(y),Number(x)];
        });
        if(shape.localName==='Point') points.push({name,kind,key:data.key,xy:path[0],note:field(pm,'description'),capacity:Number(data.capacity||capacity)});
        else fibers.push({name,path,src:data.src,dst:data.dst,drop:data.drop});
      }
    }
    check(points.length+fibers.length,'Tidak ada Point atau LineString');
    return {points,fibers,ignored};
  }
  return {read,write};
})();
