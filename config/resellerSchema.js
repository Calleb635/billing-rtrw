'use strict';

// All payment paths (including bulk updates and webhooks) settle invoices in SQLite.
// Keep the commission in separate tables so invoice totals and customer output stay unchanged.
module.exports = function initializeResellers(db) {
  const earn = packageId => `
    INSERT INTO reseller_income
      (invoice_id,reseller_id,reseller_name,customer_name,period_month,period_year,
       billing_kind,net_amount,mode,rate,commission,paid_at)
    SELECT NEW.id,r.id,r.name,c.name,NEW.period_month,NEW.period_year,
      NEW.billing_kind,NEW.amount,
      CASE WHEN pr.amount IS NOT NULL THEN 'fixed' ELSE r.commission_mode END,
      coalesce(pr.amount,r.commission_rate),
      CASE WHEN pr.amount IS NOT NULL THEN pr.amount
           WHEN r.commission_mode='fixed' THEN r.commission_rate
           ELSE CAST((NEW.amount*r.commission_rate+5000)/10000 AS INTEGER) END,
      coalesce(nullif(NEW.paid_at,''),NOW_LOCAL())
    FROM customer_resellers cr
    JOIN agents r ON r.id=cr.reseller_id
    JOIN customers c ON c.id=cr.customer_id
    LEFT JOIN agent_package_commissions pr ON NEW.billing_kind='monthly'
      AND pr.agent_id=r.id AND pr.package_id=${packageId}
    WHERE cr.customer_id=NEW.customer_id AND r.is_active=1 AND coalesce(pr.amount,r.commission_rate)>0
      AND NEW.amount>0 AND (r.commission_scope='all' OR r.commission_scope=NEW.billing_kind);
  `;
  const cancel = `UPDATE reseller_income SET voided_at=NOW_LOCAL()
    WHERE invoice_id=OLD.id AND voided_at IS NULL;`;
  db.transaction(() => {
    const columns = new Set(db.pragma('table_info(agents)').map(c=>c.name));
    for (const [key,definition] of Object.entries({
      commission_mode:"TEXT NOT NULL DEFAULT 'percent'",
      commission_rate:"INTEGER NOT NULL DEFAULT 0",
      commission_scope:"TEXT NOT NULL DEFAULT 'monthly'",
      reseller_imported:"INTEGER NOT NULL DEFAULT 0"
    })) if(!columns.has(key)) db.exec('ALTER TABLE agents ADD COLUMN '+key+' '+definition);

    const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='resellers'").get();
    if(legacy){
      // Keep invoice snapshots and member links. Old reseller IDs and agent IDs
      // are independent sequences and must never be joined by numeric equality.
      db.exec(`
        DROP TRIGGER IF EXISTS reseller_invoice_paid;
        DROP TRIGGER IF EXISTS reseller_invoice_insert;
        DROP TRIGGER IF EXISTS reseller_invoice_unpaid;
        DROP TRIGGER IF EXISTS reseller_invoice_deleted;
        DROP INDEX IF EXISTS idx_reseller_members;
        DROP INDEX IF EXISTS idx_reseller_paid_once;
        DROP INDEX IF EXISTS idx_reseller_income_history;
        ALTER TABLE customer_resellers RENAME TO old_reseller_links;
        ALTER TABLE reseller_income RENAME TO old_reseller_income;
        CREATE TEMP TABLE reseller_map(old_id INTEGER PRIMARY KEY, new_id INTEGER NOT NULL UNIQUE);
      `);
      const match=db.prepare("SELECT id FROM agents WHERE name=? COLLATE NOCASE AND phone=? AND is_active=? AND reseller_imported=0");
      const add=db.prepare("INSERT INTO agents(name,phone,is_active,username,password,reseller_imported) VALUES(?,?,?,?,?,1)");
      const update=db.prepare("UPDATE agents SET commission_mode=?,commission_rate=?,commission_scope=? WHERE id=?");
      const map=db.prepare('INSERT INTO reseller_map VALUES(?,?)');
      const {randomBytes}=require('node:crypto');
      for(const r of db.prepare('SELECT * FROM resellers').all()){
        const matches=r.phone.replace(/\D/g,'').length>=7?match.all(r.name,r.phone,r.active):[];
        const id=matches.length===1?matches[0].id:add.run(r.name,r.phone,r.active,
          'mitra-'+r.id+'-'+randomBytes(4).toString('hex'),randomBytes(32).toString('hex')).lastInsertRowid;
        update.run(r.mode,r.rate,r.scope,id);
        map.run(r.id,id);
      }
    }
    db.exec(`
    CREATE TABLE IF NOT EXISTS customer_resellers (
      customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
      reseller_id INTEGER NOT NULL REFERENCES agents(id)
    );
    CREATE INDEX IF NOT EXISTS idx_reseller_members ON customer_resellers(reseller_id);
    CREATE TABLE IF NOT EXISTS reseller_income (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      reseller_id INTEGER NOT NULL REFERENCES agents(id),
      reseller_name TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      period_month INTEGER NOT NULL, period_year INTEGER NOT NULL,
      billing_kind TEXT NOT NULL, net_amount INTEGER NOT NULL,
      mode TEXT NOT NULL, rate INTEGER NOT NULL, commission INTEGER NOT NULL,
      paid_at TEXT NOT NULL, voided_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reseller_paid_once
      ON reseller_income(invoice_id) WHERE voided_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_reseller_income_history ON reseller_income(reseller_id,id);
    `);
    if(legacy){
      db.exec(`
        INSERT INTO customer_resellers(customer_id,reseller_id)
          SELECT customer_id,new_id FROM old_reseller_links LEFT JOIN reseller_map ON old_id=reseller_id;
        INSERT INTO reseller_income(id,invoice_id,reseller_id,reseller_name,customer_name,period_month,
          period_year,billing_kind,net_amount,mode,rate,commission,paid_at,voided_at)
          SELECT id,invoice_id,new_id,reseller_name,customer_name,period_month,period_year,billing_kind,
            net_amount,mode,rate,commission,paid_at,voided_at FROM old_reseller_income LEFT JOIN reseller_map ON old_id=reseller_id;
        DROP TABLE old_reseller_links;
        DROP TABLE old_reseller_income;
        DROP TABLE resellers;
        DROP TABLE temp.reseller_map;
      `);
    }
    // R50 invoices lack a package snapshot. Use the current package once for open bills.
    if(!db.pragma('table_info(invoices)').some(c=>c.name==='commission_package_id')){
      db.exec(`
        ALTER TABLE invoices ADD COLUMN commission_package_id INTEGER;
        UPDATE invoices SET commission_package_id=(SELECT package_id FROM customers WHERE id=invoices.customer_id)
          WHERE status='unpaid';
      `);
    }
    db.exec(`
    CREATE TABLE IF NOT EXISTS agent_package_commissions(
      agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount BETWEEN 0 AND 999999999999),
      PRIMARY KEY(agent_id,package_id)
    );
    CREATE INDEX IF NOT EXISTS idx_package_commissions ON agent_package_commissions(package_id);
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_package AFTER INSERT ON invoices
    WHEN NEW.commission_package_id IS NULL BEGIN
      UPDATE invoices SET commission_package_id=(SELECT package_id FROM customers WHERE id=NEW.customer_id)
        WHERE id=NEW.id;
    END;
    DROP TRIGGER IF EXISTS reseller_invoice_paid;
    DROP TRIGGER IF EXISTS reseller_invoice_insert;
    CREATE TRIGGER reseller_invoice_paid AFTER UPDATE OF status ON invoices
      WHEN NEW.status='paid' AND OLD.status IS NOT 'paid' BEGIN ${earn('NEW.commission_package_id')} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_insert AFTER INSERT ON invoices
      WHEN NEW.status='paid' BEGIN ${earn('coalesce(NEW.commission_package_id,c.package_id)')} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_unpaid AFTER UPDATE OF status ON invoices
      WHEN OLD.status='paid' AND NEW.status IS NOT 'paid' BEGIN ${cancel} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_deleted AFTER DELETE ON invoices
      BEGIN ${cancel} END;
    `);
  }).immediate();
};
