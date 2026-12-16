'use strict';

// Times are UTC milliseconds. A failed or partial poll cannot prove absence.
const { isIPv4 } = require('node:net');
const number = ip => ip.split('.').reduce((n,part) => n*256+Number(part),0);
const inPool = (ip,start,end) => isIPv4(ip) && number(ip)>=number(start) && number(ip)<=number(end);
const mac = value => String(value || '').replace(/[:-]/g,'').toUpperCase();
const same = (lease,user,nas,station) => lease.username===user && lease.nas===nas &&
  mac(lease.station)===mac(station);

module.exports = function isolationLeases(db) {
  const all = () => db.prepare('SELECT * FROM radius_isolation_leases').all();
  const find = ip => db.prepare('SELECT * FROM radius_isolation_leases WHERE ip=?').get(ip);
  function insert(ip,user,nas,station,router,session,now,ppp) {
    db.prepare(`INSERT OR IGNORE INTO radius_isolation_leases
      (ip,username,nas,station,router,session,touched,ppp) VALUES (?,?,?,?,?,?,?,?)`)
      .run(ip,user,nas,station || '',String(router || ''),session || '',now,Number(ppp));
  }

  // Upgrade existing active records, including unconfirmed auth-iso entries.
  function seed(start,end,now=Date.now()) {
    const rows=db.prepare(`SELECT username,nas_ip,calling_station_id,session_id,framed_ip
      FROM radius_accounting WHERE status_type IN (1,3) AND framed_ip <> ''
      ORDER BY id DESC`).all();
    const known=new Set(all().map(l=>l.ip));
    for(const r of rows) {
      if (known.has(r.framed_ip) || !inPool(r.framed_ip,start,end)) continue;
      insert(r.framed_ip,r.username,r.nas_ip,r.calling_station_id,'',
        r.session_id.startsWith('auth-') ? '' : r.session_id,now,true);
      known.add(r.framed_ip);
    }
  }

  function reserve(user,nas,station,start,end,router,ppp,choose) {
    const now=Date.now();
    const leases=all();
    const previous=leases.find(l=>same(l,user,nas,station) && inPool(l.ip,start,end));
    if (previous?.seen===2) throw Error('IP reservasi sedang digunakan sesi lain di MikroTik');
    const ip=previous?.ip || choose(new Set(leases.map(l=>l.ip)));
    if (!ip) throw Error('Pool isolir penuh. Tidak ada IP yang tersedia.');
    if (previous) {
      db.prepare(`UPDATE radius_isolation_leases SET touched=?,missing=0,session='',
        router=COALESCE(NULLIF(?,''),router),ppp=? WHERE ip=?`)
        .run(now,String(router || ''),Number(ppp),ip);
    } else {
      if (find(ip)) throw Error('IP isolir sudah dicadangkan');
      insert(ip,user,nas,station,router,'',now,ppp);
    }
    return ip;
  }

  function accounting(user,nas,station,id,status,ip,start,end) {
    if (!id || ![1,2,3].includes(status)) return;
    const row=db.prepare('SELECT status_type,framed_ip FROM radius_accounting WHERE username=? AND nas_ip=? AND session_id=? ORDER BY id DESC LIMIT 1').get(user,nas,id);
    if (!row || (status!==2 && row.status_type===2)) return;
    ip=ip || row.framed_ip;
    if (status===2) {
      // Never free a later reservation on an old or duplicate Stop.
      db.prepare(`DELETE FROM radius_isolation_leases WHERE username=? AND nas=? AND session=?
        AND seen=0 AND (ip=? OR ?='')`).run(user,nas,id,ip,ip);
      return;
    }
    if (!inPool(ip,start,end)) return;
    const now=Date.now();
    insert(ip,user,nas,station,'',id,now,false);
    const lease=find(ip);
    if (lease.username!==user || lease.nas!==nas ||
        (lease.station && station && mac(lease.station)!==mac(station))) return;
    if (!lease.session || lease.session===id || status===1) {
      db.prepare('UPDATE radius_isolation_leases SET touched=?,missing=0,session=? WHERE ip=?').run(now,id,ip);
    }
  }

  // Use all routers in one complete round, to avoid freeing an address still
  // present on a different NAS. Preserve positive observations on partial reads.
  const reconcile=db.transaction((snapshots,start,end,started,now=Date.now())=>{
    let complete=snapshots.length>0;
    const active=new Set();
    const hosts=new Set(), ids=new Set();
    for (const {router,rows} of snapshots) {
      if (!Array.isArray(rows)) { complete=false; continue; }
      hosts.add(router.host);
      ids.add(String(router.id));
      for (const row of rows) {
        const ip=row?.address;
        if (!isIPv4(ip) || ip==='0.0.0.0' || !row.name) { complete=false; continue; }
        if (!inPool(ip,start,end)) continue;
        const duplicate=active.has(ip);
        active.add(ip);
        insert(ip,row.name,router.host,row['caller-id'],router.id,'',now,true);
        const existing=find(ip);
        const different=duplicate || existing.username!==row.name ||
          (existing.router && existing.router!==String(router.id)) ||
          (existing.station && row['caller-id'] && mac(existing.station)!==mac(row['caller-id']));
        db.prepare('UPDATE radius_isolation_leases SET seen=?,missing=0 WHERE ip=?').run(different ? 2 : 1,ip);
      }
    }
    if (!complete) {
      db.prepare('UPDATE radius_isolation_leases SET missing=0 WHERE missing<>0').run();
      return false;
    }
    for (const l of all()) {
      if (!l.ppp || !inPool(l.ip,start,end) || active.has(l.ip) ||
          !(hosts.has(l.nas) || ids.has(l.router)) || l.touched>=started) continue;
      if (!l.missing) {
        db.prepare('UPDATE radius_isolation_leases SET missing=? WHERE ip=?').run(now,l.ip);
      } else if (started-l.missing>=45000 && started-l.touched>=120000) {
        db.prepare('DELETE FROM radius_isolation_leases WHERE ip=?').run(l.ip);
        db.prepare(`UPDATE radius_accounting SET status_type=2,updated_at=NOW_LOCAL()
          WHERE framed_ip=? AND status_type IN (1,3) AND username=? AND nas_ip=?`).run(l.ip,l.username,l.nas);
      }
    }
    return true;
  });

  function stats(start,end) {
    const total=number(end)-number(start)+1;
    const held=all().filter(l=>inPool(l.ip,start,end));
    const used=held.length;
    const conflicts=held.filter(l=>l.seen===2).length;
    return {total,used,conflicts,free:total-used,percent:Math.round(100*used/total),warning:used*10>=total*9};
  }
  return {seed:db.transaction(seed).immediate,reserve,accounting,reconcile:reconcile.immediate,stats};
};
