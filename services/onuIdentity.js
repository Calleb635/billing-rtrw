'use strict';

function clean(v) {
  if (v && typeof v === 'object') v = v._value;
  if (!['string','number'].includes(typeof v)) return '';
  const value = String(v).trim();
  return /^(?:-|n\/a|unknown|null|undefined)$/i.test(value) ? '' : value;
}
const key = value => clean(value).toLowerCase();
function decode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// Keep the ACS identifier intact for control requests. The vendor OUI is never a customer tag.
function identity(d) {
  const id = clean(d._id || d.id);
  const parts = /^[a-f0-9]{6}-(.*)-([^-]+)$/i.exec(id);
  const info = [d.InternetGatewayDevice?.DeviceInfo, d.Device?.DeviceInfo];
  const first = (...values) => values.map(clean).find(v => v && v !== id) || '';
  const serialNumber = first(d._deviceId?._SerialNumber, d.DeviceID?.SerialNumber,
    ...info.map(x => x?.SerialNumber), d.serial_number, d.serialNumber, d['DeviceID.SerialNumber'],
    parts && decode(parts[2]));
  const model = first(...info.map(x => x?.ModelName), d._deviceId?._ProductClass,
    d.DeviceID?.ProductClass, ...info.map(x => x?.ProductClass), d.product_class, d.model, d.ModelName,
    parts && decode(parts[1]));
  const tags = [].concat(d._tags ?? d.tags ?? []).map(clean).filter(Boolean);
  return {id, tags, serialNumber:serialNumber || '-', model:model || '-'};
}

function customerMatcher(customers) {
  const tags = new Map(), users = new Map();
  function index(map, value, row) {
    const k = key(value);
    if (k) map.set(k, map.has(k) ? null : row);
  }
  for (const row of customers) {
    index(tags, row.genieacs_tag, row);
    index(users, row.pppoe_username, row);
  }
  return device => {
    const user = users.get(key(device.pppoeUsername || device.pppoe_user || device.pppoeUser));
    const candidates = new Set([device.id, device.serialNumber, device.sn, ...(device.tags || [])]
      .map(value => tags.get(key(value))).filter(Boolean));
    if (user) return user;
    if (candidates.size === 1) return candidates.values().next().value;
    return null;
  };
}

function linkCustomers(devices, db) {
  if (!devices.length) return devices;
  const match = customerMatcher(db.prepare('SELECT id, name, genieacs_tag, pppoe_username FROM customers').all());
  return devices.map(d => {
    const customer = match(d);
    const tag = clean(customer?.genieacs_tag);
    const shortTag = [tag, ...(d.tags || [])].find(t => t && key(t) !== key(d.id) && key(t) !== key(d.serialNumber || d.sn));
    return {
      ...d,
      displayTag: shortTag || tag || d.id || '-',
      customerName: customer?.name || '',
      customerId: customer?.id || null
    };
  });
}

module.exports = { identity, customerMatcher, linkCustomers };
