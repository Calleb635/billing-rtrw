'use strict';
const db = require('../config/database');

function positive(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error('ID tidak valid.');
  return Number(value);
}

function setCommission(id,body) {
  if (body.commission_rate===undefined) return;
  const {commission_mode:mode,commission_scope:scope}=body;
  if (!['monthly','one_time','all'].includes(scope) || !['fixed','percent'].includes(mode))
    throw new Error('Pilih jenis komisi dan tagihan.');
  const input = typeof body.commission_rate==='string' ? body.commission_rate.trim().replace(',','.') : '';
  let rate;
  if (mode==='percent') {
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(input) || Number(input)>100)
      throw new Error('Persentase harus 0–100 dengan maksimal dua desimal.');
    rate = Math.round(Number(input)*100); // basis points
  } else {
    if (!/^\d{1,12}$/.test(input)) throw new Error('Masukkan nominal rupiah bulat tanpa pemisah ribuan.');
    rate = Number(input);
  }
  db.prepare('UPDATE agents SET commission_mode=?,commission_rate=?,commission_scope=? WHERE id=?').run(mode,rate,scope,id);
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
  if (!db.prepare('SELECT 1 FROM agents WHERE id=? AND is_active=1').get(id))
    throw new Error('Pilih reseller yang aktif.');
  db.prepare(`INSERT INTO customer_resellers(customer_id,reseller_id) VALUES(?,?)
    ON CONFLICT(customer_id) DO UPDATE SET reseller_id=excluded.reseller_id`).run(customerId,id);
}

function options(customers) {
  const links = new Map(db.prepare('SELECT customer_id,reseller_id FROM customer_resellers').all().map(x=>[x.customer_id,x.reseller_id]));
  for (const c of customers) c.reseller_id = links.get(c.id) || null;
  return db.prepare('SELECT id,name,username,is_active active FROM agents ORDER BY name COLLATE NOCASE').all();
}

function invoiceNames(invoices) {
  if (!invoices.length) return {};
  const rows = db.prepare(`SELECT i.id, CASE WHEN i.status='paid' THEN h.reseller_name
    WHEN i.status='unpaid' AND r.is_active=1 AND (r.commission_scope='all' OR r.commission_scope=i.billing_kind) THEN r.name END AS name
    FROM invoices i LEFT JOIN customer_resellers cr ON cr.customer_id=i.customer_id
    LEFT JOIN agents r ON r.id=cr.reseller_id
    LEFT JOIN reseller_income h ON h.invoice_id=i.id AND h.voided_at IS NULL
    WHERE i.id IN (${invoices.map(()=>'?').join(',')})`).all(...invoices.map(i=>i.id));
  return Object.fromEntries(rows.map(x=>[x.id,x.name]));
}

function packageRates(){
  return db.prepare(`SELECT r.agent_id,r.package_id,r.amount,p.name,p.price,
    (SELECT count(*) FROM customer_resellers x JOIN customers c ON c.id=x.customer_id
      WHERE x.reseller_id=r.agent_id AND c.package_id=p.id) customers
    FROM agent_package_commissions r JOIN packages p ON p.id=r.package_id
    ORDER BY p.name COLLATE NOCASE,p.id`).all();
}
function rateEditor(){
  const agents=db.prepare(`SELECT id,name,username,is_active,commission_mode,commission_rate,commission_scope
    FROM agents ORDER BY is_active DESC,name COLLATE NOCASE`).all();
  return {agents,rates:packageRates()};
}

function saveRates(packageId,changes){
  const id=positive(packageId);
  if(!changes || typeof changes!=='object' || Array.isArray(changes))throw Error('Data komisi tidak valid.');
  db.transaction(()=>{
    if(!db.prepare('SELECT id FROM packages WHERE id=?').get(id))throw Error('Paket tidak ditemukan.');
    const get=db.prepare('SELECT id FROM agents WHERE id=?');
    const put=db.prepare(`INSERT INTO agent_package_commissions(agent_id,package_id,amount) VALUES(?,?,?)
      ON CONFLICT(agent_id,package_id) DO UPDATE SET amount=excluded.amount`);
    const clear=db.prepare('DELETE FROM agent_package_commissions WHERE agent_id=? AND package_id=?');
    for(const [key,amount] of Object.entries(changes)){
      const agentId=positive(key);
      if(!get.get(agentId))throw Error('Reseller tidak ditemukan.');
      if(amount===''){clear.run(agentId,id);continue;}
      if(typeof amount!=='string'||!/^\d{1,12}$/.test(amount))throw Error('Isi rupiah bulat tanpa pemisah ribuan.');
      put.run(agentId,id,Number(amount));
    }
  }).immediate();
}

function report(query) {
  const list = db.prepare(`SELECT r.id,
    (SELECT count(*) FROM customer_resellers WHERE reseller_id=r.id) AS customers,
    coalesce(t.earned,0) AS earned, coalesce(t.paid,0) AS paid
    FROM agents r LEFT JOIN (SELECT reseller_id,sum(commission) earned,count(*) paid
      FROM reseller_income WHERE voided_at IS NULL GROUP BY reseller_id) t ON t.reseller_id=r.id
    ORDER BY r.is_active DESC,r.name COLLATE NOCASE`).all();
  const selected = query.id ? positive(query.id) : null;
  const params = selected ? [selected] : [];
  const where = selected ? ' WHERE reseller_id=?' : '';
  const count = db.prepare('SELECT count(*) FROM reseller_income'+where).pluck().get(...params);
  const pages = Math.max(1,Math.ceil(count/50));
  const page = Math.min(query.page ? positive(query.page) : 1,pages);
  const history = db.prepare('SELECT * FROM reseller_income'+where+' ORDER BY id DESC LIMIT 50 OFFSET ?').all(...params,(page-1)*50);
  return {list,selected,page,pages,history,rates:packageRates()};
}
module.exports = {saveRates,rateEditor,packageRates,setCommission,assign,options,invoiceNames,report};
