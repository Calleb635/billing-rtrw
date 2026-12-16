'use strict';
const db = require('../config/database');
const {logger} = require('../config/logger');

// Date-only inputs include the whole last day. Timestamps from prepaidPeriod
// use the billing timezone (the same timezone as SQLite NOW_LOCAL).
function prepaidExpired(customer, localTime) {
  if (customer.package_billing_type !== 'prepaid' || !customer.expired_at) return false;
  const value = String(customer.expired_at).trim().replace('T',' ');
  if (!/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/.test(value)) return false;
  if (value.length === 10) return localTime.slice(0,10) > value;
  return localTime >= (value.length === 16 ? value + ':00' : value);
}

function shouldIsolate(customer, localTime, expiryOnly=false) {
  if (customer.status !== 'active' || Number(customer.auto_isolate ?? 1) === 0) return false;
  if (prepaidExpired(customer,localTime)) return true;
  if (expiryOnly || Number(localTime.slice(8,10)) < (Number(customer.isolate_day) || 10)) return false;
  return Boolean(db.prepare(
    "SELECT 1 FROM invoices WHERE customer_id=? AND status='unpaid' AND billing_kind='monthly' LIMIT 1"
  ).get(customer.id));
}

const inFlight = new Set();
async function runIsolation(expiryOnly) {
  const {suspendCustomer} = require('./customerService');
  const localTime = db.prepare('SELECT NOW_LOCAL()').pluck().get();
  const read = db.prepare(`SELECT c.id,c.status,c.auto_isolate,c.isolate_day,c.expired_at,
    p.billing_type AS package_billing_type FROM customers c
    LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=?`);
  const candidates = expiryOnly ? db.prepare(`SELECT c.id FROM customers c
    JOIN packages p ON p.id=c.package_id
    WHERE c.status='active' AND COALESCE(c.auto_isolate,1)<>0 AND p.billing_type='prepaid'
      AND c.expired_at IS NOT NULL AND substr(c.expired_at,1,10)<=?`).all(localTime.slice(0,10))
    : db.prepare("SELECT id FROM customers WHERE status='active' AND COALESCE(auto_isolate,1)<>0").all();
  let count=0;
  for (const {id} of candidates) {
    if (inFlight.has(id)) continue;
    inFlight.add(id);
    try {
      // Re-check immediately before acting, in case an admin changed the
      // exemption or a payment arrived while another customer reconnected.
      const customer=read.get(id);
      if (!customer || !shouldIsolate(customer,localTime,expiryOnly)) continue;
      await suspendCustomer(id);
      count++;
    } catch (err) {
      logger.error('[CRON] Gagal isolir pelanggan #' + id + ': ' + err.message);
    } finally {
      inFlight.delete(id);
    }
  }
  if (count || !expiryOnly) logger.info('[CRON] Pelanggan baru diisolir: ' + count);
  return count;
}

module.exports={
  shouldIsolate,
  runDailyIsolation:()=>runIsolation(false),
  runPrepaidExpiry:()=>runIsolation(true)
};
