const db = require('../config/database');
const { getCurrentTimeInfo } = require('../config/settingsManager');

const MAX_ITEMS = 12;

function listCatalog() {
  return db.prepare('SELECT id, name, kind, price FROM billing_catalog ORDER BY name COLLATE NOCASE, id').all();
}

function saveCatalogItem(data) {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const price = Number(data.price);
  const kind = data.kind;
  if (!name || name.length > 80) throw new Error('Isi nama item dengan maksimal 80 karakter.');
  if (!['addon', 'service'].includes(kind)) throw new Error('Pilih jenis item yang valid.');
  if (typeof data.price !== 'string' || !/^\d+$/.test(data.price) || price < 1 || price > 999999999) {
    throw new Error('Harga harus berupa rupiah bulat dari Rp1 sampai Rp999.999.999.');
  }
  if (data.id) {
    const result = db.prepare('UPDATE billing_catalog SET name = ?, kind = ?, price = ? WHERE id = ?')
      .run(name, kind, price, Number(data.id));
    if (!result.changes) throw new Error('Item tidak ditemukan.');
    return;
  }
  db.prepare('INSERT INTO billing_catalog (name, kind, price) VALUES (?, ?, ?)').run(name, kind, price);
}

function removeCatalogItem(id) {
  const result = db.prepare('DELETE FROM billing_catalog WHERE id = ?').run(Number(id));
  if (!result.changes) throw new Error('Item tidak ditemukan.');
}

function getMonthlyItems(customerId) {
  return db.prepare(`
    SELECT i.id, i.name, i.kind, i.price
    FROM customer_billing_items AS c
    JOIN billing_catalog AS i ON i.id = c.item_id
    WHERE c.customer_id = ?
    ORDER BY i.name COLLATE NOCASE, i.id
  `).all(customerId);
}

function getSelectedItems(rawIds) {
  const ids = rawIds == null ? [] : Array.isArray(rawIds) ? rawIds : [rawIds];
  if (ids.length > MAX_ITEMS || ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error(`Pilih maksimal ${MAX_ITEMS} item yang valid.`);
  }
  if (!ids.length) return [];
  const selected = [...new Set(ids.map(Number))];
  const items = db.prepare(`
    SELECT id, name, kind, price FROM billing_catalog
    WHERE id IN (${selected.map(() => '?').join(', ')})
    ORDER BY name COLLATE NOCASE, id
  `).all(...selected);
  if (items.length !== selected.length) throw new Error('Sebagian item sudah dihapus. Muat ulang halaman.');
  return items;
}

const saveMonthlyItems = db.transaction((customerId, rawIds) => {
  const customer = db.prepare('SELECT id, package_id FROM customers WHERE id = ?').get(customerId);
  if (!customer) throw new Error('Pelanggan tidak ditemukan.');
  const items = getSelectedItems(rawIds);
  if (items.length && !customer.package_id) throw new Error('Pilih pelanggan yang memiliki paket internet.');
  db.prepare('DELETE FROM customer_billing_items WHERE customer_id = ?').run(customerId);
  const insert = db.prepare('INSERT INTO customer_billing_items (customer_id, item_id) VALUES (?, ?)');
  for (const item of items) insert.run(customerId, item.id);
});

function snapshotItems(items) {
  return items.map(({ name, kind, price }) => ({ name, kind, amount: price }));
}

function itemTotal(items) {
  return items.reduce((total, item) => total + item.amount, 0);
}

const issueOneTimeInvoice = db.transaction((customerId, rawIds, token) => {
  if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) throw new Error('Muat ulang formulir tagihan sekali bayar.');
  const existing = db.prepare('SELECT id, customer_id FROM invoices WHERE creation_token = ?').get(token);
  if (existing) {
    if (existing.customer_id !== customerId) throw new Error('Muat ulang formulir tagihan sekali bayar.');
    return Number(existing.id);
  }
  if (!db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId)) throw new Error('Pelanggan tidak ditemukan.');
  const items = snapshotItems(getSelectedItems(rawIds));
  if (!items.length) throw new Error('Pilih minimal satu item.');
  const { month, year } = getCurrentTimeInfo();
  const result = db.prepare(`
    INSERT INTO invoices (customer_id, period_month, period_year, billing_kind, amount, line_items, creation_token)
    VALUES (?, ?, ?, 'one_time', ?, ?, ?)
  `).run(customerId, month, year, itemTotal(items), JSON.stringify(items), token);
  return Number(result.lastInsertRowid);
});

function invoiceItems(invoice, packageName) {
  const items = JSON.parse(invoice.line_items || '[]');
  if (items.length) return items;
  return [{
    name: invoice.billing_kind === 'one_time' ? 'Tagihan sekali bayar' : (packageName || 'Paket Internet'),
    kind: invoice.billing_kind === 'one_time' ? 'service' : 'package',
    amount: Number(invoice.amount || 0)
  }];
}

function invoiceDiscount(items) {
  const item = items.find(row => row.kind === 'admin_discount');
  return item ? -Number(item.amount) : 0;
}

const setInvoiceDiscount = db.transaction((invoiceId, input, expectedAmount) => {
  if (typeof input !== 'string' || !/^\d+$/.test(input) || !Number.isSafeInteger(Number(input))) {
    throw new Error('Masukkan diskon dalam rupiah bulat, minimal 0.');
  }
  const invoice = db.prepare(
    'SELECT i.*, p.name AS package_name FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN packages p ON p.id=c.package_id WHERE i.id=?'
  ).get(invoiceId);
  if (!invoice || invoice.status !== 'unpaid') throw new Error('Diskon hanya dapat diubah pada tagihan belum lunas.');
  const items = invoiceItems(invoice, invoice.package_name);
  const previous = invoiceDiscount(items);
  const gross = Number(invoice.amount) + previous;
  const discount = Number(input);
  if (discount > gross) throw new Error('Diskon melebihi nominal awal tagihan.');
  if (discount === previous) return invoice.amount;
  if (String(invoice.amount) !== expectedAmount) throw new Error('Nominal sudah berubah. Muat ulang tabel sebelum menyimpan.');
  const expires = Date.parse(invoice.payment_expires_at || '');
  if ((invoice.payment_link || invoice.payment_reference || invoice.payment_order_id) &&
      (!Number.isFinite(expires) || expires > Date.now())) {
    throw new Error('Tagihan memiliki transaksi gateway aktif. Selesaikan transaksi sebelum mengubah nominal.');
  }
  if (db.prepare("SELECT 1 FROM collector_payment_requests WHERE invoice_id=? AND status='pending' LIMIT 1").get(invoiceId)) {
    throw new Error('Periksa permintaan pembayaran kolektor yang masih menunggu sebelum mengubah nominal.');
  }

  const lines = items.filter(row => row.kind !== 'admin_discount');
  if (discount) lines.push({ kind: 'admin_discount', name: 'Diskon tagihan', amount: -discount });
  const net = gross - discount;
  db.prepare('UPDATE invoices SET amount=?, line_items=? WHERE id=?').run(net, JSON.stringify(lines), invoiceId);
  // Static QRIS amounts include all unpaid invoices of the customer.
  db.prepare("UPDATE invoices SET qris_unique_code=NULL, qris_amount_unique=NULL, qris_assigned_at=NULL WHERE customer_id=? AND status='unpaid' AND qris_amount_unique IS NOT NULL")
    .run(invoice.customer_id);
  return net;
});

function customCharges(customerId) {
  return db.prepare('SELECT * FROM customer_custom_charges WHERE customer_id = ? ORDER BY id').all(customerId);
}

function removeCustomCharge(customerId, id) {
  db.prepare('DELETE FROM customer_custom_charges WHERE customer_id = ? AND id = ?').run(customerId, id);
}

function customLine(row) {
  const name = row.quantity === 1 ? row.name : `${row.name} (${row.quantity} × Rp ${row.price.toLocaleString('id-ID')})`;
  return { name, kind: 'addon', quantity: row.quantity, unit_price: row.price, amount: row.quantity * row.price };
}

function saveCustomCharges(customerId, rows) {
  if (rows === undefined) return;
  if (!Array.isArray(rows) || rows.length > MAX_ITEMS) throw new Error('Maksimal 12 biaya tambahan per formulir.');
  const insert = db.prepare('INSERT INTO customer_custom_charges (customer_id,name,quantity,price,frequency) VALUES (?,?,?,?,?)');
  const standalone = [];
  for (const row of rows) {
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    const quantity = Number(row?.quantity);
    const price = Number(row?.price);
    if (!name || name.length > 80 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9999 ||
        !Number.isSafeInteger(price) || price < 1 || price > 999999999 ||
        !['once','monthly','separate'].includes(row.frequency)) throw new Error('Periksa nama, jumlah, harga, dan jenis penagihan biaya tambahan.');
    if (row.frequency === 'separate') standalone.push(customLine({ name, quantity, price }));
    else insert.run(customerId, name, quantity, price, row.frequency);
  }
  if (standalone.length) {
    const { month, year } = getCurrentTimeInfo();
    db.prepare(`INSERT INTO invoices (customer_id,period_month,period_year,billing_kind,amount,line_items)
      VALUES (?,?,?,'one_time',?,?)`).run(customerId, month, year, itemTotal(standalone), JSON.stringify(standalone));
  }
}

module.exports = {
  customCharges, removeCustomCharge, customLine, saveCustomCharges,
  invoiceDiscount, setInvoiceDiscount: setInvoiceDiscount.immediate,
  MAX_ITEMS,
  listCatalog,
  saveCatalogItem,
  removeCatalogItem,
  getMonthlyItems,
  saveMonthlyItems: saveMonthlyItems.immediate,
  snapshotItems,
  itemTotal,
  issueOneTimeInvoice: issueOneTimeInvoice.immediate,
  invoiceItems
};
