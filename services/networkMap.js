'use strict';
const db = require('../config/database');
const types = ['server','pop','closure','odc','odp','customer'];
const capacities = [2,4,8,16];
db.exec(`
  CREATE TABLE IF NOT EXISTS network_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, name TEXT NOT NULL,
    lat REAL NOT NULL, lng REAL NOT NULL, capacity INTEGER, note TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS network_fibers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
    src TEXT, dst TEXT, path TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_map_customers_odp ON customers(odp_id);
  CREATE TRIGGER IF NOT EXISTS map_odp_add BEFORE INSERT ON customers
  WHEN NEW.odp_id IS NOT NULL AND (SELECT count(*) FROM customers WHERE odp_id=NEW.odp_id)>=(SELECT port_capacity FROM odps WHERE id=NEW.odp_id)
  BEGIN SELECT RAISE(ABORT,'Port ODP penuh'); END;
  CREATE TRIGGER IF NOT EXISTS map_odp_move BEFORE UPDATE OF odp_id ON customers
  WHEN NEW.odp_id IS NOT NULL AND NEW.odp_id IS NOT OLD.odp_id AND (SELECT count(*) FROM customers WHERE odp_id=NEW.odp_id)>=(SELECT port_capacity FROM odps WHERE id=NEW.odp_id)
  BEGIN SELECT RAISE(ABORT,'Port ODP penuh'); END;
  CREATE TRIGGER IF NOT EXISTS map_odp_delete AFTER DELETE ON odps BEGIN
    DELETE FROM network_fibers WHERE src='o'||OLD.id OR dst='o'||OLD.id;
  END;
`);

function check(test, message) {
  if (!test) throw new RangeError(message);
}
function coords(pair) {
  check(Array.isArray(pair) && pair.length===2 && pair.every(v=>
    ['number','string'].includes(typeof v) && String(v).trim() && Number.isFinite(Number(v)))
    && Math.abs(pair[0])<=90 && Math.abs(pair[1])<=180,'Koordinat tidak valid');
  return pair.map(Number);
}
function read(odps, customers) {
  const points = db.prepare('SELECT * FROM network_points ORDER BY name').all()
    .map(p=>({...p,key:'n'+p.id,xy:[p.lat,p.lng],used:0}));
  const counts = new Map();
  for (const c of customers) counts.set(Number(c.odp_id),(counts.get(Number(c.odp_id))||0)+1);
  for (const o of odps) {
    o.used = counts.get(o.id)||0;
    o.free = Math.max(0,o.port_capacity-o.used);
    if(o.lat==null || o.lng==null || !String(o.lat).trim() || !String(o.lng).trim()) continue;
    try {
      points.push({key:'o'+o.id,kind:'odp',name:o.name,xy:coords([o.lat,o.lng]),capacity:o.port_capacity,used:o.used,note:o.description||''});
    } catch { /* Keep legacy ODPs without valid GPS in their table. */ }
  }
  const index = new Map(points.map(p=>[p.key,p]));
  const fibers = db.prepare('SELECT * FROM network_fibers ORDER BY id').all();
  for (const line of fibers) {
    line.path=JSON.parse(line.path);
    const a=index.get(line.src), b=index.get(line.dst);
    if(a && b) {
      a.used++;
      line.path[0]=a.xy;
      line.path[line.path.length-1]=b.xy;
    }
  }
  return {points,fibers};
}

function snapshot() {
  return read(db.prepare('SELECT * FROM odps').all(),db.prepare('SELECT odp_id FROM customers').all());
}
function label(value) {
  const name=String(value??'').trim();
  check(name && name.length<=180,'Nama wajib diisi, maksimal 180 karakter');
  return name;
}
const pointSignature=p=>JSON.stringify([p.kind,p.name.toLowerCase(),p.xy]);
const lineSignature=l=>JSON.stringify([l.name,l.path,l.src||null,l.dst||null]);

function save({action,points=[],fibers=[],remove}, importing=false) {
  check(Array.isArray(points) && Array.isArray(fibers) && points.length+fibers.length<=(importing?10000:1),'Jumlah objek tidak valid');
  const state=snapshot();
  const existing=new Map(state.points.map(p=>[p.key,p]));
  if(action==='delete' && !importing) {
    check(/^[nl]\d+$/.test(remove),'Objek tidak valid');
    if(remove[0]==='l') db.prepare('DELETE FROM network_fibers WHERE id=?').run(Number(remove.slice(1)));
    else {
      check(!state.fibers.some(l=>l.src===remove||l.dst===remove),'Lepas Fiberline yang terkait terlebih dahulu');
      db.prepare('DELETE FROM network_points WHERE id=?').run(Number(remove.slice(1)));
    }
    return {deleted:true};
  }
  const aliases=new Map(), signatures=new Map(state.points.map(p=>[pointSignature(p),p.key]));
  const seenLines=new Set(state.fibers.map(lineSignature));
  let saved=0, skipped=0;
  for(const item of points) {
    const kind=item.kind, name=label(item.name), xy=coords(item.xy);
    const note=String(item.note||'').slice(0,1000);
    check(types.includes(kind),'Jenis titik tidak valid');
    const capacity=['odc','odp'].includes(kind)?Number(item.capacity||8):null;
    if(capacity!==null) check(capacities.includes(capacity),'Splitter tidak valid');
    const sig=pointSignature({kind,name,xy});
    let key=signatures.get(sig);
    if(importing && key) skipped++;
    else if(!importing && item.key) {
      const old=existing.get(item.key);
      check(old && old.kind===kind && kind!=='odp','Titik tidak ditemukan');
      check(!capacity || capacity>=old.used,'Splitter lebih kecil dari jumlah jalur terpakai');
      db.prepare('UPDATE network_points SET name=?,lat=?,lng=?,capacity=?,note=? WHERE id=?').run(name,...xy,capacity,note,old.id);
      saved++;
      continue;
    } else {
      check(!key,'Titik sudah ada');
      if(kind==='odp') {
        check(importing,'Gunakan formulir ODP');
        key='o'+db.prepare('INSERT INTO odps(name,lat,lng,port_capacity,description) VALUES(?,?,?,?,?)').run(name,...xy,capacity,note).lastInsertRowid;
      } else {
        key='n'+db.prepare('INSERT INTO network_points(kind,name,lat,lng,capacity,note) VALUES(?,?,?,?,?,?)').run(kind,name,...xy,capacity,note).lastInsertRowid;
      }
      signatures.set(sig,key);
      existing.set(key,{kind,xy,capacity,used:0});
      saved++;
    }
    if(importing && item.key) {
      check(!aliases.has(item.key),'ID titik ganda');
      aliases.set(item.key,key);
    }
  }
  let vertices=0;
  const pairs=new Set(state.fibers.filter(l=>l.src).map(l=>l.src+':'+l.dst));
  for(const item of fibers) {
    const name=label(item.name);
    check(Array.isArray(item.path) && item.path.length>=2 && (vertices+=item.path.length)<=150000,'Jumlah koordinat jalur tidak valid');
    const path=item.path.map(coords);
    const src=importing?aliases.get(item.src):item.src, dst=importing?aliases.get(item.dst):item.dst;
    const old=!importing && item.id ? state.fibers.find(l=>l.id===item.id):null;
    if(old && old.src) {
      existing.get(old.src).used--;
      pairs.delete(old.src+':'+old.dst);
    }
    if(item.src || item.dst) {
      const a=existing.get(src), b=existing.get(dst);
      check(a && b && src!==dst && !['odp','customer'].includes(a.kind),'Titik Fiberline tidak valid');
      path[0]=a.xy;
      path[path.length-1]=b.xy;
      if(importing && pairs.has(src+':'+dst)) {skipped++;continue;}
      check(!pairs.has(src+':'+dst),'Jalur ini sudah terhubung');
      check(!a.capacity || a.used<a.capacity,'Port splitter penuh');
      a.used++;
      pairs.add(src+':'+dst);
    }
    const sig=lineSignature({name,path,src,dst});
    if(importing && seenLines.has(sig)) {skipped++;continue;}
    seenLines.add(sig);
    const args=[name,src||null,dst||null,JSON.stringify(path)];
    if(old) db.prepare('UPDATE network_fibers SET name=?,src=?,dst=?,path=? WHERE id=?').run(...args,old.id);
    else db.prepare('INSERT INTO network_fibers(name,src,dst,path) VALUES(?,?,?,?)').run(...args);
    saved++;
  }
  return {saved,skipped};
}
module.exports={read,save:db.transaction(save).immediate};
