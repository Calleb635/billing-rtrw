/**
 * Service: Logika Billing & Tagihan
 */
const db = require('../config/database');
const billingItems = require('./billingItemsService');
const { logger } = require('../config/logger');
const auditTrail = require('./auditTrailService');
const { calculateExpiredAt } = require('./prepaidPeriod');
const { getNowLocalISO, getCurrentDateInTimezone } = require('../config/settingsManager');

function daysInMonth(year, month1to12) {
  return new Date(year, month1to12, 0).getDate();
}

function parseInstallYMD(installDate) {
  if (!installDate || typeof installDate !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(installDate.trim());
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}

function countInvoicesForCustomer(customerId) {
  const r = db.prepare("SELECT COUNT(*) as c FROM invoices WHERE customer_id=? AND billing_kind='monthly'").get(customerId);
  return r ? Number(r.c) || 0 : 0;
}

/**
 * Hitung nominal tagihan + catatan otomatis (promo siklus & prorata bulan pertama).
 * Promo: pakai promo_price untuk N invoice pertama per pelanggan (promo_cycles), lalu harga normal.
 * Prorata: jika paket mengaktifkan prorate_first_invoice, belum pernah ada invoice,
 *          tanggal pasang (install_date) di bulan/tahun tagihan yang sama → proporsi sisa hari bulan.
 */
function computeInvoiceAmountAndMeta(customer, pkg, periodMonth, periodYear) {
  const price = Number(pkg.price) || 0;
  const promoRaw = pkg.promo_price;
  const promoPrice = promoRaw != null && promoRaw !== '' ? Number(promoRaw) : null;
  const promoCycles = Math.max(0, parseInt(pkg.promo_cycles, 10) || 0);
  const promoUsed = Math.max(0, parseInt(customer.promo_cycles_used, 10) || 0);
  const prorateEnabled = !!pkg.prorate_first_invoice;

  const usePromo = promoPrice != null && Number.isFinite(promoPrice) && promoCycles > 0 && promoUsed < promoCycles;
  let amount = usePromo ? promoPrice : price;

  const priorCount = countInvoicesForCustomer(customer.id);
  const isFirstEverInvoice = priorCount === 0;
  let prorated = false;
  let billableDays = null;
  let dim = null;

  if (prorateEnabled && isFirstEverInvoice && customer.install_date) {
    const inst = parseInstallYMD(String(customer.install_date));
    if (inst && inst.y === periodYear && inst.m === periodMonth) {
      dim = daysInMonth(periodYear, periodMonth);
      billableDays = Math.min(dim, Math.max(1, dim - inst.d + 1));
      amount = Math.round(amount * (billableDays / dim));
      prorated = billableDays < dim;
    }
  }

  const baseAmount = amount;
  let taxAmount = 0;
  const metaParts = [];
  
  if (usePromo) {
    metaParts.push(`Promo siklus ${promoUsed + 1}/${promoCycles} @ Rp ${Number(promoPrice).toLocaleString('id-ID')}`);
  }
  if (prorated && billableDays != null && dim != null) {
    metaParts.push(`Prorata ${billableDays}/${dim} hari`);
  }

  // PPN Calculation
  if (pkg.use_ppn === 1) {
    const ppnPct = Number(pkg.ppn_percentage) || 11.0;
    const ppnVal = Math.round(baseAmount * (ppnPct / 100));
    taxAmount += ppnVal;
    metaParts.push(`PPN ${ppnPct}% (Rp ${ppnVal.toLocaleString('id-ID')})`);
  }

  // USO Calculation
  if (pkg.use_uso === 1) {
    const usoPct = Number(pkg.uso_percentage) || 1.75;
    const usoVal = Math.round(baseAmount * (usoPct / 100));
    taxAmount += usoVal;
    metaParts.push(`USO ${usoPct}% (Rp ${usoVal.toLocaleString('id-ID')})`);
  }

  const finalAmount = baseAmount + taxAmount;
  const notesAuto = metaParts.length ? `AUTO: ${metaParts.join(' | ')}` : '';

  return {
    amount: Math.max(0, Math.round(finalAmount)),
    bumpPromo: usePromo,
    prorated: prorateEnabled && isFirstEverInvoice && billableDays != null,
    notesAuto
  };
}

const usageDateFormat = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
});

function invoiceUsagePeriod(customer, pkg, month, year, prorated) {
  const dateInMonth = (offset, day) => {
    const last = new Date(Date.UTC(year, Number(month) + offset, 0));
    last.setUTCDate(Math.min(day, last.getUTCDate()));
    return last;
  };
  const installed = parseInstallYMD(customer.install_date);
  let start;
  let end;
  if (prorated && installed) {
    start = dateInMonth(0, installed.d);
    end = dateInMonth(0, 31);
  } else if (pkg.billing_type === 'prepaid') {
    const expiry = parseInstallYMD(customer.expired_at);
    const midMonth = expiry && expiry.d < daysInMonth(expiry.y, expiry.m);
    const day = customer.prepaid_renewal_day || (midMonth ? expiry.d : null);
    if (pkg.duration_days > 0) {
      start = dateInMonth(0, expiry?.d || installed?.d || 1);
      end = new Date(start);
      end.setUTCDate(end.getUTCDate() + Number(pkg.duration_days));
    } else {
      start = dateInMonth(0, day || 1);
      end = day ? dateInMonth(1, day) : dateInMonth(0, 31);
    }
  } else {
    const day = Number(customer.isolate_day) || 10;
    start = dateInMonth(-1, day);
    end = dateInMonth(0, day);
    if (installed) {
      const activation = new Date(Date.UTC(installed.y, installed.m - 1, installed.d));
      if (activation > start && activation <= end) start = activation;
    }
  }
  return usageDateFormat.format(start) + ' – ' + usageDateFormat.format(end);
}

function insertMonthlyInvoice(customer, pkg, month, year, amount, notes, prorated = false) {
  const customerId = customer.id;
  const period = invoiceUsagePeriod(customer, pkg, month, year, prorated);
  const addons = billingItems.snapshotItems(billingItems.getMonthlyItems(customerId));
  const custom = billingItems.customCharges(customerId).map(billingItems.customLine);
  const items = [{ name: pkg.name || 'Paket Internet', kind: 'package', amount }, ...addons, ...custom];
  const result = db.prepare(`
    INSERT INTO invoices (customer_id, period_month, period_year, amount, notes, line_items, usage_period, package_billing_type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(customerId, month, year, billingItems.itemTotal(items), notes, JSON.stringify(items), period, pkg.billing_type === 'prepaid' ? 'prepaid' : 'postpaid');
  db.prepare("DELETE FROM customer_custom_charges WHERE customer_id = ? AND frequency = 'once'").run(customerId);
  return result;
}

function createMonthlyInvoice(customer, pkg, month, year) {
  const { amount, bumpPromo, notesAuto, prorated } = computeInvoiceAmountAndMeta(customer, pkg, month, year);
  const result = insertMonthlyInvoice(customer, pkg, month, year, amount, notesAuto, prorated);
  if (bumpPromo) {
    db.prepare('UPDATE customers SET promo_cycles_used = COALESCE(promo_cycles_used, 0) + 1 WHERE id = ?').run(customer.id);
    customer.promo_cycles_used = (Number(customer.promo_cycles_used) || 0) + 1;
  }
  return result.lastInsertRowid;
}

function findMonthlyInvoice(customerId, month, year) {
  return db.prepare(`
    SELECT id, status, amount, notes FROM invoices
    WHERE customer_id = ? AND period_month = ? AND period_year = ? AND billing_kind = 'monthly'
    ORDER BY id LIMIT 1
  `).get(customerId, month, year);
}

function generateMonthlyInvoices(month, year, { includePrepaid = false } = {}) {
  return db.transaction(() => {
    const customers = db.prepare("SELECT * FROM customers WHERE status IN ('active','ditangguhkan') AND package_id IS NOT NULL").all();
    const existing = db.prepare("SELECT customer_id FROM invoices WHERE period_month = ? AND period_year = ? AND billing_kind = 'monthly'").all(month, year);
    const existingIds = new Set(existing.map(invoice => invoice.customer_id));
    const selectPackage = db.prepare('SELECT * FROM packages WHERE id = ?');
    const activate = db.prepare("UPDATE customers SET status = 'active' WHERE id = ?");
    let created = 0;
    for (const customer of customers) {
      if (existingIds.has(customer.id)) continue;
      const pkg = selectPackage.get(customer.package_id);
      if (!pkg || (pkg.billing_type === 'prepaid' && (!includePrepaid || customer.status !== 'active'))) continue;
      createMonthlyInvoice(customer, pkg, month, year);
      if (customer.status === 'ditangguhkan') activate.run(customer.id);
      created++;
    }
    return created;
  }).immediate();
}

function generateInvoiceForCustomer(customerId, month, year) {
  const cid = Number(customerId);
  const m = Number(month);
  const y = Number(year);
  if (!Number.isSafeInteger(cid) || cid <= 0) throw new Error('Customer ID tidak valid');
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new Error('Bulan tidak valid');
  if (!Number.isInteger(y) || y < 2000 || y > 3000) throw new Error('Tahun tidak valid');

  return db.transaction(() => {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(cid);
    if (!customer) throw new Error('Pelanggan tidak ditemukan');
    if (!customer.package_id) throw new Error('Pelanggan belum memiliki paket');
    const exists = findMonthlyInvoice(cid, m, y);
    if (exists) return { created: false, invoiceId: exists.id, customerName: customer.name };
    const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(customer.package_id);
    if (!pkg) throw new Error('Paket pelanggan tidak ditemukan');
    const invoiceId = createMonthlyInvoice(customer, pkg, m, y);
    return { created: true, invoiceId, customerName: customer.name };
  }).immediate();
}

function payInvoiceForCustomerPeriod(customerId, month, year, paidByName, notes) {
  const cid = Number(customerId);
  const m = Number(month);
  const y = Number(year);
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('Customer ID tidak valid');
  if (!Number.isFinite(m) || m < 1 || m > 12) throw new Error('Bulan tidak valid');
  if (!Number.isFinite(y) || y < 2000 || y > 3000) throw new Error('Tahun tidak valid');

  const customer = db.prepare('SELECT id, name FROM customers WHERE id=?').get(cid);
  if (!customer) throw new Error('Pelanggan tidak ditemukan');

  const inv = findMonthlyInvoice(cid, m, y);
  if (inv && inv.status === 'paid') {
    return { created: false, paid: false, alreadyPaid: true, invoiceId: inv.id, customerName: customer.name };
  }

  const ensure = generateInvoiceForCustomer(cid, m, y);
  markAsPaid(ensure.invoiceId, paidByName, notes);
  return { created: ensure.created, paid: true, alreadyPaid: false, invoiceId: ensure.invoiceId, customerName: ensure.customerName };
}

function payInvoicesForCustomerMonths(customerId, year, months, paidByName, notes) {
  const cid = Number(customerId);
  const y = Number(year);
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('Customer ID tidak valid');
  if (!Number.isFinite(y) || y < 2000 || y > 3000) throw new Error('Tahun tidak valid');

  const rawMonths = Array.isArray(months) ? months : (months == null ? [] : [months]);
  const selectedMonths = [...new Set(rawMonths.map(m => parseInt(m)).filter(m => Number.isFinite(m) && m >= 1 && m <= 12))].sort((a, b) => a - b);
  if (selectedMonths.length === 0) throw new Error('Pilih minimal 1 bulan');

  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
  if (!customer) throw new Error('Pelanggan tidak ditemukan');
  if (!customer.package_id) throw new Error('Pelanggan belum memiliki paket');

  const pkg = db.prepare('SELECT * FROM packages WHERE id=?').get(customer.package_id);
  if (!pkg) throw new Error('Paket pelanggan tidak ditemukan');

  const payInv = db.prepare(`UPDATE invoices SET status='paid', paid_at=NOW_LOCAL(), paid_by_name=?, notes=? WHERE id=?`);

  const paidInvoiceIds = [];
  const summary = { customerName: customer.name, year: y, paidMonths: [], alreadyPaidMonths: [], createdMonths: [], totalAmount: 0, totalMonths: 0 };
  const run = db.transaction(() => {
    for (const m of selectedMonths) {
      let inv = findMonthlyInvoice(cid, m, y);
      if (inv && inv.status === 'paid') {
        summary.alreadyPaidMonths.push(m);
        continue;
      }
      if (!inv) {
        const invoiceId = createMonthlyInvoice(customer, pkg, m, y);
        inv = db.prepare('SELECT id, amount, notes FROM invoices WHERE id = ?').get(invoiceId);
        summary.createdMonths.push(m);
      }
      const finalNotes = [inv.notes, notes].filter(Boolean).join(' | ');
      payInv.run(paidByName || 'Admin', finalNotes, inv.id);
      paidInvoiceIds.push(inv.id);
      summary.paidMonths.push(m);
      summary.totalAmount += Number(inv.amount) || 0;
      summary.totalMonths += 1;
    }
  });
  run.immediate();

  if (summary.totalMonths > 0) {
    renewCustomerPrepaidValidity(cid, summary.totalMonths, paidInvoiceIds);
  }

  return summary;
}

function getPaidMonthsForCustomerYear(customerId, year) {
  const cid = Number(customerId);
  const y = Number(year);
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('Customer ID tidak valid');
  if (!Number.isFinite(y) || y < 2000 || y > 3000) throw new Error('Tahun tidak valid');
  const rows = db.prepare(`
    SELECT period_month
    FROM invoices
    WHERE customer_id=? AND period_year=? AND status='paid' AND billing_kind='monthly'
    ORDER BY period_month ASC
  `).all(cid, y);
  return rows.map(r => r.period_month);
}

function getCustomerBillingYearSummary(customerId, year) {
  const cid = Number(customerId);
  const y = Number(year);
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('Customer ID tidak valid');
  if (!Number.isFinite(y) || y < 2000 || y > 3000) throw new Error('Tahun tidak valid');

  const customer = db.prepare(`
    SELECT c.id, c.name, p.price as package_price
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE c.id=?
  `).get(cid);
  if (!customer) throw new Error('Pelanggan tidak ditemukan');

  const invoices = db.prepare(`
    SELECT period_month as month, status, amount
    FROM invoices
    WHERE customer_id=? AND period_year=? AND billing_kind='monthly'
    ORDER BY period_month ASC
  `).all(cid, y);

  return {
    customerId: customer.id,
    customerName: customer.name,
    year: y,
    packagePrice: customer.package_price || 0,
    invoices
  };
}

function getAllInvoices({ month, year, status, search, invoiceId, limit = 300 } = {}) {
  let q = `
    SELECT i.*, c.name as customer_name, c.phone as customer_phone, c.genieacs_tag, p.name as package_name
    FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE 1=1
  `;
  const params = [];
  if (Number.isSafeInteger(Number(invoiceId)) && Number(invoiceId) > 0) {
    q += ' AND i.id=?';
    params.push(Number(invoiceId));
    month = year = status = search = undefined;
  }
  if (month)  { q += ' AND i.period_month=?'; params.push(parseInt(month)); }
  if (year)   { q += ' AND i.period_year=?';  params.push(parseInt(year)); }
  if (status && status !== 'all') { q += ' AND i.status=?'; params.push(status); }
  if (search) {
    q += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.genieacs_tag LIKE ?)';
    const s = `%${search}%`;
    params.push(s, s, s);
  }
  q += ` ORDER BY i.period_year DESC, i.period_month DESC, c.name ASC LIMIT ${parseInt(limit)}`;
  const rows = db.prepare(q).all(...params);

  const mns = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  const customerUnpaidCache = {};

  return rows.map(inv => {
    inv.discountAmount = billingItems.invoiceDiscount(JSON.parse(inv.line_items || '[]'));
    if (inv.status === 'unpaid') {
      const cid = inv.customer_id;
      if (!customerUnpaidCache[cid]) {
        customerUnpaidCache[cid] = db.prepare(`
          SELECT id, period_month, period_year, amount, qris_amount_unique, qris_unique_code, billing_kind
          FROM invoices
          WHERE customer_id = ? AND status = 'unpaid'
          ORDER BY period_year ASC, period_month ASC
        `).all(cid);
      }
      const unpaidList = customerUnpaidCache[cid] || [];
      const unpaidCount = unpaidList.length;
      const totalUnpaidAmount = unpaidList.reduce((sum, u) => sum + (Number(u.amount) || 0), 0);
      const unpaidPeriods = unpaidList.map(u => u.billing_kind === 'one_time' ? `Sekali bayar #${u.id}` : `${mns[u.period_month - 1]} ${u.period_year}`).join(', ');
      
      const code = Number(inv.qris_unique_code || 0);
      const qrisAmt = Number(inv.qris_amount_unique || 0);
      const accumulatedQrisAmount = (code > 0 && totalUnpaidAmount > 0)
        ? (totalUnpaidAmount + code)
        : (qrisAmt > 0 ? qrisAmt : totalUnpaidAmount);

      return {
        ...inv,
        unpaidCount,
        totalUnpaidAmount,
        unpaidPeriods,
        accumulatedQrisAmount
      };
    }
    return {
      ...inv,
      unpaidCount: 1,
      totalUnpaidAmount: Number(inv.amount || 0),
      unpaidPeriods: inv.billing_kind === 'one_time' ? `Sekali bayar #${inv.id}` : `${mns[inv.period_month - 1]} ${inv.period_year}`,
      accumulatedQrisAmount: Number(inv.qris_amount_unique || inv.amount || 0)
    };
  });
}

function withDueDate(row) {
  if (!row) return row;
  const { due_type, due_day, due_expiry, renewal_day, ...invoice } = row;
  if (invoice.billing_kind === 'one_time') return invoice;
  const month = Number(invoice.period_month);
  const year = Number(invoice.period_year);
  if (!(month >= 1 && month <= 12 && year >= 2000 && year <= 9999)) return invoice;
  const last = daysInMonth(year, month);
  let day = Number(due_day) || 10;
  if (due_type === 'prepaid') {
    const expiry = parseInstallYMD(due_expiry);
    const midMonth = expiry && expiry.d < daysInMonth(expiry.y, expiry.m);
    day = Number(renewal_day) || (midMonth ? expiry.d : last);
  }
  const date = new Date(Date.UTC(year, month - 1, Math.max(1, Math.min(day, last))));
  invoice.due_date_label = usageDateFormat.format(date);
  return invoice;
}

const invoiceBillingLabel = `CASE WHEN i.billing_kind = 'monthly' THEN
  CASE COALESCE(i.package_billing_type, p.billing_type)
    WHEN 'prepaid' THEN 'Prabayar'
    WHEN 'postpaid' THEN 'Pascabayar'
  END || CASE WHEN i.package_billing_type IS NULL THEN ' (paket saat ini)' ELSE '' END
END AS billing_type_label,
  COALESCE(i.package_billing_type, p.billing_type) AS due_type,
  c.isolate_day AS due_day, c.expired_at AS due_expiry, c.prepaid_renewal_day AS renewal_day`;

function getCustomerInvoices(customerId, { unpaidOnly = false } = {}) {
  return db.prepare(`
    SELECT i.*, ${invoiceBillingLabel}
    FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE i.customer_id = ?
      ${unpaidOnly ? "AND LOWER(COALESCE(i.status, 'unpaid')) NOT IN ('paid', 'lunas', 'cancelled', 'batal')" : ''}
    ORDER BY i.period_year DESC, i.period_month DESC, i.id DESC
  `).all(customerId).map(withDueDate);
}

function getInvoiceById(id) {
  return withDueDate(db.prepare(`
    SELECT i.*, ${invoiceBillingLabel}, c.name as customer_name, c.phone as customer_phone, c.address, c.genieacs_tag,
           p.name as package_name
    FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE i.id = ?
  `).get(id));
}

// Database-only step so invoice settlement and prepaid validity can commit together.
const settlePrepaidPeriod = db.transaction((customerId, multiplier, invoiceIds) => {
  const customer = db.prepare(`
    SELECT c.*, p.billing_type, p.duration_days
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE c.id = ?
  `).get(customerId);

  if (!customer || customer.billing_type !== 'prepaid') {
    return null;
  }

  let newExpiredAt;
  let renewalDay = null;
  if (customer.duration_days > 0) {
    const today = getNowLocalISO().slice(0, 10);
    const expiry = String(customer.expired_at || '').slice(0, 10);
    const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry > today ? expiry : today;
    const periods = Math.max(1, parseInt(multiplier, 10) || 1);
    newExpiredAt = calculateExpiredAt(baseDate, customer.duration_days, periods);
    if (invoiceIds.length) {
      const updatePeriod = db.prepare('UPDATE invoices SET usage_period=? WHERE id=? AND customer_id=?');
      let start = new Date(baseDate + 'T00:00:00Z');
      for (const invoiceId of invoiceIds) {
        const end = new Date(start);
        end.setUTCDate(end.getUTCDate() + Number(customer.duration_days));
        updatePeriod.run(usageDateFormat.format(start) + ' – ' + usageDateFormat.format(end), invoiceId, customerId);
        start = end;
      }
    }
  } else {
    const period = db.prepare(`
      SELECT period_year, period_month FROM invoices
      WHERE customer_id = ? AND status = 'paid' AND billing_kind = 'monthly'
        AND period_month BETWEEN 1 AND 12 AND period_year BETWEEN 2000 AND 9998
      ORDER BY period_year DESC, period_month DESC LIMIT 1
    `).get(customerId);
    if (!period) return null;
    renewalDay = customer.prepaid_renewal_day;
    if (!renewalDay && customer.expired_at) {
      const expiry = new Date(String(customer.expired_at).slice(0, 10) + 'T00:00:00Z');
      const lastDay = new Date(Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth() + 1, 0));
      if (expiry.getUTCDate() < lastDay.getUTCDate()) renewalDay = expiry.getUTCDate();
    }
    const month = Number(period.period_month);
    const end = new Date(Date.UTC(period.period_year, renewalDay ? month + 1 : month, 0));
    if (renewalDay) end.setUTCDate(Math.min(renewalDay, end.getUTCDate()));
    newExpiredAt = end.toISOString().slice(0, 10) + ' 23:59:59';
  }

  db.prepare('UPDATE customers SET expired_at = ?, prepaid_renewal_day = ? WHERE id = ?').run(newExpiredAt, renewalDay, customerId);
  return { customer, newExpiredAt };
});

function extendPrepaidPeriod(customerId, multiplier = 1, invoiceIds = []) {
  return settlePrepaidPeriod.immediate(customerId, multiplier, invoiceIds);
}

function renewCustomerPrepaidValidity(customerId, multiplier = 1, invoiceIds = []) {
  try {
    const renewal = extendPrepaidPeriod(customerId, multiplier, invoiceIds);
    if (!renewal) return null;
    const { customer, newExpiredAt } = renewal;

    // If customer was suspended / isolated, automatically activate & sync
    if (customer.status === 'suspended' && newExpiredAt.slice(0, 10) >= getNowLocalISO().slice(0, 10)) {
      try {
        const customerSvc = require('./customerService');
        customerSvc.activateCustomer(customerId).catch(err => {
          logger.warn(`[Prepaid Renewal] Auto activate error for ${customer.name}: ${err.message}`);
        });
      } catch (e) {}
    }

    return newExpiredAt;
  } catch (err) {
    logger.error(`[Prepaid Renewal] Error renewing customer ${customerId}:`, err);
    return null;
  }
}

function hasExpiredPrepaidAccess(customerId) {
  const row = db.prepare(`
    SELECT c.expired_at FROM customers c JOIN packages p ON p.id = c.package_id
    WHERE c.id = ? AND p.billing_type = 'prepaid'
  `).get(customerId);
  return Boolean(row?.expired_at && row.expired_at.slice(0, 10) < getNowLocalISO().slice(0, 10));
}

function countUnpaidMonthlyInvoices(customerId) {
  return db.prepare("SELECT COUNT(*) AS count FROM invoices WHERE customer_id = ? AND status = 'unpaid' AND billing_kind = 'monthly'")
    .get(customerId).count;
}

function markAsPaid(invoiceId, paidByName, notes, actor = null) {
  const invId = Number(invoiceId);
  if (!invId) return { changes: 0, error: 'Invalid invoice ID' };

  const existing = db.prepare('SELECT id, customer_id, period_month, period_year, amount, status, notes, billing_kind FROM invoices WHERE id=?').get(invId);
  if (!existing) return { changes: 0, error: 'Invoice tidak ditemukan' };
  if (existing.status === 'paid') {
    return { changes: 0, alreadyPaid: true, invoice: existing };
  }

  // Gabungkan notes jika sudah ada
  let finalNotes = existing.notes || '';
  if (notes) {
    finalNotes = finalNotes ? `${finalNotes} | ${notes}` : notes;
  }

  const result = db.prepare(`
    UPDATE invoices SET status='paid', paid_at=NOW_LOCAL(), paid_by_name=?, notes=? WHERE id=? AND status != 'paid'
  `).run(paidByName || 'Admin', finalNotes, invId);

  if (result.changes > 0 && existing.customer_id && existing.billing_kind === 'monthly') {
    renewCustomerPrepaidValidity(existing.customer_id, 1, [invId]);

    // Auto-unisolate pascabayar jika semua tagihan sudah lunas
    try {
      const unpaidRemaining = countUnpaidMonthlyInvoices(existing.customer_id);
      if (unpaidRemaining === 0 && !hasExpiredPrepaidAccess(existing.customer_id)) {
        const cust = db.prepare('SELECT id, status FROM customers WHERE id=?').get(existing.customer_id);
        if (cust && (cust.status === 'suspended' || cust.status === 'isolated')) {
          const customerSvc = require('./customerService');
          customerSvc.activateCustomer(existing.customer_id).catch(err => {
            logger.warn(`[Billing] Auto-activate error for customer ${existing.customer_id}: ${err.message}`);
          });
        }
      }
    } catch (_) {}
  }

  if (result.changes > 0 && existing.customer_id) {
    try {
      const cust = db.prepare('SELECT name FROM customers WHERE id=?').get(existing.customer_id);
      const soundboxSvc = require('./soundboxService');
      soundboxSvc.queueSoundboxEvent({
        type: 'invoice',
        title: 'Tagihan #' + invId,
        amount: existing.amount,
        customerName: cust?.name || 'Pelanggan'
      });
    } catch (e) {
      logger.warn('[Soundbox] Billing invoice event error: ' + (e?.message || e));
    }
  }

  // Catat audit trail jika berhasil
  if (result.changes > 0 && actor) {
    auditTrail.logAuditTrail({
      action: 'MARK_INVOICE_PAID',
      entity_type: 'invoice',
      entity_id: String(invId),
      actor_type: actor.type || 'unknown',
      actor_id: actor.id || null,
      actor_name: actor.name || null,
      details: {
        customer_id: existing.customer_id,
        period: `${existing.period_month}/${existing.period_year}`,
        amount: existing.amount,
        paid_by: paidByName || 'Admin',
        notes: finalNotes
      },
      ip_address: actor.ip || null,
      user_agent: actor.userAgent || null
    });
  }

  return result;
}

function markAsUnpaid(invoiceId) {
  return db.prepare(`UPDATE invoices SET status='unpaid', paid_at=NULL, paid_by_name='', notes='' WHERE id=?`).run(invoiceId);
}

function deleteInvoice(id, actor = null) {
  const invoice = db.prepare('SELECT id, customer_id, period_month, period_year, amount FROM invoices WHERE id=?').get(id);
  const result = db.prepare('DELETE FROM invoices WHERE id=?').run(id);

  // Catat audit trail jika berhasil
  if (result.changes > 0 && actor && invoice) {
    auditTrail.logAuditTrail({
      action: 'DELETE_INVOICE',
      entity_type: 'invoice',
      entity_id: String(id),
      actor_type: actor.type || 'unknown',
      actor_id: actor.id || null,
      actor_name: actor.name || null,
      details: {
        customer_id: invoice.customer_id,
        period: `${invoice.period_month}/${invoice.period_year}`,
        amount: invoice.amount
      },
      ip_address: actor.ip || null,
      user_agent: actor.userAgent || null
    });
  }

  return result;
}

function getInvoiceSummary(month, year) {
  const total  = db.prepare('SELECT COUNT(*) as count, SUM(amount) as total FROM invoices WHERE period_month=? AND period_year=?').get(month, year);
  const paid   = db.prepare("SELECT COUNT(*) as count, SUM(amount) as total FROM invoices WHERE period_month=? AND period_year=? AND status='paid'").get(month, year);
  const unpaid = db.prepare("SELECT COUNT(*) as count, SUM(amount) as total FROM invoices WHERE period_month=? AND period_year=? AND status='unpaid'").get(month, year);
  return { total, paid, unpaid };
}

function getMonthlyRevenue(year) {
  return db.prepare(`
    SELECT period_month as month,
           SUM(CASE WHEN status='paid' THEN amount ELSE 0 END) as revenue,
           COUNT(*) as total_invoices,
           SUM(CASE WHEN status='paid' THEN 1 ELSE 0 END) as paid_count,
           SUM(CASE WHEN status='unpaid' THEN 1 ELSE 0 END) as unpaid_count
    FROM invoices WHERE period_year=?
    GROUP BY period_month ORDER BY period_month
  `).all(year);
}

function getDashboardStats() {
  const now = getCurrentDateInTimezone();
  const m = now.getMonth() + 1;
  const y = now.getFullYear();
  const totalRevenue  = db.prepare("SELECT SUM(amount) as t FROM invoices WHERE status='paid'").get();
  const thisMonth     = db.prepare("SELECT SUM(amount) as t FROM invoices WHERE status='paid' AND period_month=? AND period_year=?").get(m, y);
  const pendingAmount = db.prepare("SELECT SUM(amount) as t FROM invoices WHERE status='unpaid'").get();
  const unpaidCount   = db.prepare("SELECT COUNT(*) as c FROM invoices WHERE status='unpaid'").get();
  return {
    totalRevenue:  totalRevenue.t  || 0,
    thisMonth:     thisMonth.t     || 0,
    pendingAmount: pendingAmount.t || 0,
    unpaidCount:   unpaidCount.c   || 0,
  };
}

function getRecentPayments(limit = 8) {
  return db.prepare(`
    SELECT i.*, c.name as customer_name FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    WHERE i.status='paid' ORDER BY i.paid_at DESC LIMIT ?
  `).all(limit);
}

function getTopUnpaid(limit = 5) {
  return db.prepare(`
    SELECT c.name, c.phone, COUNT(*) as unpaid_count, SUM(i.amount) as total_unpaid
    FROM invoices i JOIN customers c ON i.customer_id = c.id
    WHERE i.status='unpaid'
    GROUP BY c.id ORDER BY unpaid_count DESC LIMIT ?
  `).all(limit);
}

function getInvoicesByAny(val) {
  if (!val) return [];
  const raw = String(val || '').trim();
  const cleanVal = raw.replace(/\D/g, '');
  
  // Find customer ID first using phone, pppoe, or genieacs_tag
  let customer = null;
  
  if (cleanVal.length >= 8) {
    customer = db.prepare(`SELECT id FROM customers WHERE phone LIKE ?`).get(`%${cleanVal}%`);
  }
  
  if (!customer) {
    customer = db.prepare(`SELECT id FROM customers WHERE pppoe_username = ? OR genieacs_tag = ?`).get(raw, raw);
  }

  if (customer) {
    return db.prepare(`
      SELECT i.*, ${invoiceBillingLabel},
             c.name as customer_name,
             c.phone as customer_phone,
             c.address as customer_address,
             c.pppoe_username,
             c.genieacs_tag,
             c.connection_type,
             c.static_ip,
             c.status as customer_status,
             c.router_id,
             c.install_date,
             c.isolate_day,
             c.isolir_profile,
             p.name as package_name,
             p.price as package_price,
             r.name as router_name
      FROM invoices i
      JOIN customers c ON i.customer_id = c.id
      LEFT JOIN packages p ON c.package_id = p.id
      LEFT JOIN routers r ON c.router_id = r.id
      WHERE i.customer_id = ?
      ORDER BY i.period_year DESC, i.period_month DESC
    `).all(customer.id).map(withDueDate);
  }

  const keyword = raw.toLowerCase();
  if (keyword.length < 3) return [];
  
  return db.prepare(`
    SELECT i.*, ${invoiceBillingLabel},
           c.name as customer_name,
           c.phone as customer_phone,
           c.address as customer_address,
           c.pppoe_username,
           c.genieacs_tag,
           c.connection_type,
           c.static_ip,
           c.mac_address,
           c.status as customer_status,
           c.router_id,
           c.install_date,
           c.isolate_day,
           c.isolir_profile,
           p.name as package_name,
           p.price as package_price,
           r.name as router_name
    FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    LEFT JOIN packages p ON c.package_id = p.id
    LEFT JOIN routers r ON c.router_id = r.id
    WHERE lower(c.name) LIKE ?
       OR lower(c.phone) LIKE ?
       OR lower(c.genieacs_tag) LIKE ?
       OR lower(c.pppoe_username) LIKE ?
       OR lower(c.mac_address) LIKE ?
    ORDER BY i.period_year DESC, i.period_month DESC
    LIMIT 300
  `).all(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`).map(withDueDate);
}

function getUnpaidInvoicesByCustomerId(customerId, { monthlyOnly = false } = {}) {
  return db.prepare(`
    SELECT i.*, ${invoiceBillingLabel}, p.name as package_name
    FROM invoices i
    JOIN customers c ON i.customer_id = c.id
    LEFT JOIN packages p ON c.package_id = p.id
    WHERE i.customer_id = ? AND i.status = 'unpaid'
      ${monthlyOnly ? "AND i.billing_kind = 'monthly'" : ''}
    ORDER BY i.period_year ASC, i.period_month ASC
  `).all(customerId).map(withDueDate);
}

function getTodayRevenue() {
  return db.prepare(`
    SELECT SUM(amount) as total, COUNT(*) as count 
    FROM invoices 
    WHERE status='paid' AND date(paid_at) = date(NOW_LOCAL())
  `).get();
}

/**
 * Buat tagihan susulan untuk bulan kalender **tanggal pasang** (prorata sisa hari),
 * hanya jika belum ada invoice periode itu. Dasar nominal: **harga reguler** paket (bukan harga promo).
 */
function createInstallProrataCatchUpInvoice(customerId) {
  return db.transaction(applyInstallProrataCatchUpInvoice).immediate(customerId);
}

function applyInstallProrataCatchUpInvoice(customerId) {
  const cid = Number(customerId);
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('ID pelanggan tidak valid');

  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
  if (!customer) throw new Error('Pelanggan tidak ditemukan');
  if (!customer.package_id) throw new Error('Pelanggan belum memiliki paket');
  if (!customer.install_date) throw new Error('Isi tanggal pasang (install_date) di data pelanggan');

  const inst = parseInstallYMD(String(customer.install_date));
  if (!inst) throw new Error('Format tanggal pasang tidak valid (gunakan YYYY-MM-DD)');

  const pkg = db.prepare('SELECT * FROM packages WHERE id=?').get(customer.package_id);
  if (!pkg) throw new Error('Paket tidak ditemukan');
  if (!pkg.prorate_first_invoice) throw new Error('Paket ini belum mengaktifkan opsi prorata tagihan pertama');

  const periodMonth = inst.m;
  const periodYear = inst.y;

  const exists = findMonthlyInvoice(cid, periodMonth, periodYear);
  if (exists) {
    throw new Error(`Sudah ada tagihan untuk periode pasang ${String(periodMonth).padStart(2, '0')}/${periodYear}`);
  }

  const dim = daysInMonth(periodYear, periodMonth);
  const billableDays = Math.min(dim, Math.max(1, dim - inst.d + 1));
  const basePrice = Number(pkg.price) || 0;
  const baseAmount = Math.max(0, Math.round(basePrice * (billableDays / dim)));
  
  let taxAmount = 0;
  const metaParts = [`Susulan prorata bulan pasang (${billableDays}/${dim} hari, dasar harga reguler Rp ${basePrice.toLocaleString('id-ID')})`];

  // PPN
  if (pkg.use_ppn === 1) {
    const ppnPct = Number(pkg.ppn_percentage) || 11.0;
    const ppnVal = Math.round(baseAmount * (ppnPct / 100));
    taxAmount += ppnVal;
    metaParts.push(`PPN ${ppnPct}% (Rp ${ppnVal.toLocaleString('id-ID')})`);
  }

  // USO
  if (pkg.use_uso === 1) {
    const usoPct = Number(pkg.uso_percentage) || 1.75;
    const usoVal = Math.round(baseAmount * (usoPct / 100));
    taxAmount += usoVal;
    metaParts.push(`USO ${usoPct}% (Rp ${usoVal.toLocaleString('id-ID')})`);
  }

  const finalAmount = baseAmount + taxAmount;
  const notesAuto = `AUTO: ${metaParts.join(' | ')}`;

  const r = insertMonthlyInvoice(customer, pkg, periodMonth, periodYear, finalAmount, notesAuto, true);
  const invoice = db.prepare('SELECT amount FROM invoices WHERE id = ?').get(r.lastInsertRowid);

  return {
    invoiceId: r.lastInsertRowid,
    amount: invoice.amount,
    periodMonth,
    periodYear,
    customerName: customer.name,
    billableDays,
    daysInMonth: dim
  };
}

function updatePaymentInfo(invoiceId, data) {
  const { 
    gateway, order_id, link, reference, payload, expires_at 
  } = data;
  
  return db.prepare(`
    UPDATE invoices SET 
      payment_gateway = ?,
      payment_order_id = ?,
      payment_link = ?,
      payment_reference = ?,
      payment_payload = ?,
      payment_expires_at = ?
    WHERE id = ?
  `).run(gateway, order_id, link, reference, payload ? JSON.stringify(payload) : null, expires_at, invoiceId);
}

module.exports = {
  getCustomerInvoices,
  getInvoicesByAny,
  getUnpaidInvoicesByCustomerId,
  renewCustomerPrepaidValidity, extendPrepaidPeriod,
  generateMonthlyInvoices, generateInvoiceForCustomer, createInstallProrataCatchUpInvoice, payInvoiceForCustomerPeriod, payInvoicesForCustomerMonths, getPaidMonthsForCustomerYear, getCustomerBillingYearSummary, getAllInvoices, getInvoiceById,
  countUnpaidMonthlyInvoices, hasExpiredPrepaidAccess,
  markAsPaid, markAsUnpaid, deleteInvoice,
  getInvoiceSummary, getMonthlyRevenue,
  getDashboardStats, getRecentPayments, getTopUnpaid,
  getTodayRevenue,
  updatePaymentInfo
};
