'use strict';

// All payment paths (including bulk updates and webhooks) settle invoices in SQLite.
// Keep the commission in separate tables so invoice totals and customer output stay unchanged.
module.exports = function initializeResellers(db) {
  const earn = `
    INSERT INTO reseller_income
      (invoice_id,reseller_id,reseller_name,customer_name,period_month,period_year,
       billing_kind,net_amount,mode,rate,commission,paid_at)
    SELECT NEW.id,r.id,r.name,c.name,NEW.period_month,NEW.period_year,
      NEW.billing_kind,NEW.amount,r.mode,r.rate,
      CASE WHEN r.mode='fixed' THEN r.rate
           ELSE CAST((NEW.amount*r.rate+5000)/10000 AS INTEGER) END,
      coalesce(nullif(NEW.paid_at,''),NOW_LOCAL())
    FROM customer_resellers cr
    JOIN resellers r ON r.id=cr.reseller_id
    JOIN customers c ON c.id=cr.customer_id
    WHERE cr.customer_id=NEW.customer_id AND r.active=1 AND r.rate>0
      AND NEW.amount>0 AND (r.scope='all' OR r.scope=NEW.billing_kind);
  `;
  const cancel = `UPDATE reseller_income SET voided_at=NOW_LOCAL()
    WHERE invoice_id=OLD.id AND voided_at IS NULL;`;
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS resellers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      scope TEXT NOT NULL CHECK(scope IN ('monthly','one_time','all')),
      mode TEXT NOT NULL CHECK(mode IN ('fixed','percent')),
      rate INTEGER NOT NULL CHECK(rate>=0 AND (mode='fixed' OR rate<=10000))
    );
    CREATE TABLE IF NOT EXISTS customer_resellers (
      customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
      reseller_id INTEGER NOT NULL REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_reseller_members ON customer_resellers(reseller_id);
    CREATE TABLE IF NOT EXISTS reseller_income (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      reseller_id INTEGER NOT NULL REFERENCES resellers(id),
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
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_paid AFTER UPDATE OF status ON invoices
      WHEN NEW.status='paid' AND OLD.status IS NOT 'paid' BEGIN ${earn} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_insert AFTER INSERT ON invoices
      WHEN NEW.status='paid' BEGIN ${earn} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_unpaid AFTER UPDATE OF status ON invoices
      WHEN OLD.status='paid' AND NEW.status IS NOT 'paid' BEGIN ${cancel} END;
    CREATE TRIGGER IF NOT EXISTS reseller_invoice_deleted AFTER DELETE ON invoices
      BEGIN ${cancel} END;
  `)).immediate();
};
