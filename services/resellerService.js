'use strict';
const db = require('../config/database');

function positive(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error('ID tidak valid.');
  return Number(value);
}

function save(body) {
  const name = String(body.name || '').trim();
  const phone = String(body.phone || '').trim();
  const {mode,scope,active} = body;
  if (!name || name.length>80 || !/^[+0-9 ()-]{0,25}$/.test(phone)) throw new Error('Periksa nama dan nomor telepon.');
  if (!['monthly','one_time','all'].includes(scope) || !['fixed','percent'].includes(mode) || !['0','1'].includes(active))
    throw new Error('Pilih jenis komisi, tagihan, dan status.');
  const input = typeof body.rate==='string' ? body.rate.trim().replace(',','.') : '';
  let rate;
  if (mode==='percent') {
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(input) || Number(input)>100)
      throw new Error('Persentase harus 0–100 dengan maksimal dua desimal.');
    rate = Math.round(Number(input)*100); // basis points
  } else {
    if (!/^\d{1,12}$/.test(input)) throw new Error('Masukkan nominal rupiah bulat tanpa pemisah ribuan.');
    rate = Number(input);
  }
  const values = [name,phone,mode,rate,scope,Number(active)];
  try {
    if (body.id) {
      const result = db.prepare('UPDATE resellers SET name=?,phone=?,mode=?,rate=?,scope=?,active=? WHERE id=?').run(...values,positive(body.id));
      if (!result.changes) throw new Error('Reseller tidak ditemukan.');
    } else {
      db.prepare('INSERT INTO resellers(name,phone,mode,rate,scope,active) VALUES(?,?,?,?,?,?)').run(...values);
    }
  } catch (e) {
    if (e.code==='SQLITE_CONSTRAINT_UNIQUE') throw new Error('Nama reseller sudah digunakan.');
    throw e;
  }
}

function assign(customerId, value, admin) {
  if (value === undefined) return;
  if (!admin) throw new Error('Hanya admin yang dapat memilih reseller.');
  if (value === '') {
    db.prepare('DELETE FROM customer_resellers WHERE customer_id=?').run(customerId);
    return;
  }
  const id = positive(value);
  const current = db.prepare('SELECT reseller_id FROM customer_resellers WHERE customer_id=?').get(customerId);
  if (current?.reseller_id===id) return;
  if (!db.prepare('SELECT 1 FROM resellers WHERE id=? AND active=1').get(id))
    throw new Error('Pilih reseller yang aktif.');
  db.prepare(`INSERT INTO customer_resellers(customer_id,reseller_id) VALUES(?,?)
    ON CONFLICT(customer_id) DO UPDATE SET reseller_id=excluded.reseller_id`).run(customerId,id);
}

function options(customers) {
  const links = new Map(db.prepare('SELECT customer_id,reseller_id FROM customer_resellers').all().map(x=>[x.customer_id,x.reseller_id]));
  for (const c of customers) c.reseller_id = links.get(c.id) || null;
  return db.prepare('SELECT id,name,active FROM resellers ORDER BY name COLLATE NOCASE').all();
}

function invoiceNames(invoices) {
  if (!invoices.length) return {};
  const rows = db.prepare(`SELECT i.id, CASE WHEN i.status='paid' THEN h.reseller_name
    WHEN i.status='unpaid' AND r.active=1 AND (r.scope='all' OR r.scope=i.billing_kind) THEN r.name END AS name
    FROM invoices i LEFT JOIN customer_resellers cr ON cr.customer_id=i.customer_id
    LEFT JOIN resellers r ON r.id=cr.reseller_id
    LEFT JOIN reseller_income h ON h.invoice_id=i.id AND h.voided_at IS NULL
    WHERE i.id IN (${invoices.map(()=>'?').join(',')})`).all(...invoices.map(i=>i.id));
  return Object.fromEntries(rows.map(x=>[x.id,x.name]));
}

function report(query) {
  const list = db.prepare(`SELECT r.*,
    (SELECT count(*) FROM customer_resellers WHERE reseller_id=r.id) AS customers,
    coalesce(t.earned,0) AS earned, coalesce(t.paid,0) AS paid
    FROM resellers r LEFT JOIN (SELECT reseller_id,sum(commission) earned,count(*) paid
      FROM reseller_income WHERE voided_at IS NULL GROUP BY reseller_id) t ON t.reseller_id=r.id
    ORDER BY r.active DESC,r.name COLLATE NOCASE`).all();
  const selected = query.id ? positive(query.id) : null;
  const params = selected ? [selected] : [];
  const where = selected ? ' WHERE reseller_id=?' : '';
  const count = db.prepare('SELECT count(*) FROM reseller_income'+where).pluck().get(...params);
  const pages = Math.max(1,Math.ceil(count/50));
  const page = Math.min(query.page ? positive(query.page) : 1,pages);
  const history = db.prepare('SELECT * FROM reseller_income'+where+' ORDER BY id DESC LIMIT 50 OFFSET ?').all(...params,(page-1)*50);
  return {list,selected,page,pages,history};
}
module.exports = {save,assign,options,invoiceNames,report};
