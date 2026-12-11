const { isIPv4 } = require('node:net');
const parse5 = require('parse5');
const db = require('../config/database');
const routers = require('./mikrotikService');

const cleanIp = value => String(value || '').replace(/^::ffff:/i, '');
const pending = new Map();
const isolated = new Set(['suspended', 'isolated', 'isolir', 'inactive']);

async function routerSessions(routerId, ip) {
  const conn = await routers.getConnection(routerId);
  try {
    const sessions = [];
    for (const [type, menu, field] of [
      ['pppoe', '/ppp/active', 'name'], ['hotspot', '/ip/hotspot/active', 'user']
    ]) {
      const rows = await conn.client.menu(menu).where('address', ip).get();
      for (const row of rows) {
        if (row.address === ip) sessions.push({ routerId, type, username: row[field] });
      }
    }
    return sessions;
  } finally {
    conn.api.close();
  }
}

async function findCustomer(address) {
  const ip = cleanIp(address);
  if (!isIPv4(ip) || ip.startsWith('127.') || ip === '0.0.0.0') return null;
  const ids = routers.getAllRouters().filter(r => Number(r.is_active) === 1).map(r => r.id);
  if (!ids.length) ids.push(null);
  const sessions = (await Promise.all(ids.map(id => routerSessions(id, ip)))).flat();
  if (sessions.length > 1) return null;
  const records = db.prepare("SELECT id, name, status FROM customers WHERE connection_type='static' AND static_ip=?").all(ip);
  if (sessions.length) {
    const session = sessions[0];
    if (!session.username || records.length) return null;
    const column = session.type === 'hotspot' ? 'hotspot_username' : 'pppoe_username';
    records.push(...db.prepare(`SELECT id, name, status FROM customers
      WHERE COALESCE(connection_type, 'pppoe')=? AND ${column}=? AND (router_id=? OR router_id IS NULL)`)
      .all(session.type, session.username, session.routerId));
  }
  if (records.length !== 1) return null;
  const customer = records[0];
  if (!isolated.has(customer.status)) return { active: true };
  const { total } = db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM invoices WHERE customer_id=? AND status='unpaid'").get(customer.id);
  return { identity: customer.name + ' (#' + customer.id + ')', total: 'Rp ' + Number(total).toLocaleString('id-ID') };
}

function lookupCustomer(address) {
  if (!pending.has(address)) {
    pending.set(address, findCustomer(address).finally(() => pending.delete(address)));
  }
  return pending.get(address);
}

// Build this section on the server, including for templates saved before it was reserved.
function renderPage(html, customer) {
  const doc = parse5.parse(html);
  const panel = parse5.parseFragment('<div class="info-grid"><div><div class="meta-label">Identitas pelanggan</div><div class="meta-val"></div></div><div><div class="meta-label">Total tagihan belum lunas</div><div class="meta-val"></div></div></div>').childNodes[0];
  const values = customer ? [customer.identity, customer.total] : ['Pelanggan belum teridentifikasi', 'Belum tersedia'];
  panel.childNodes.forEach((item, index) => {
    const parent = item.childNodes[1];
    parent.childNodes.push({ nodeName: '#text', value: values[index], parentNode: parent });
  });
  let body, card, placed = false;
  function visit(parent) {
    for (const node of [...(parent.childNodes || [])]) {
      if (node.tagName === 'body') body = node;
      const classes = (node.attrs || []).find(a => a.name === 'class')?.value.split(/\s+/) || [];
      if (classes.includes('card') && !card) card = node;
      if (classes.includes('info-grid')) {
        const i = parent.childNodes.indexOf(node);
        parent.childNodes.splice(i, 1, ...(placed ? [] : [panel]));
        panel.parentNode = placed ? panel.parentNode : parent;
        placed = true;
      } else visit(node);
    }
  }
  visit(doc);
  if (!placed) {
    const parent = card || body;
    parent.childNodes.push(panel);
    panel.parentNode = parent;
  }
  return parse5.serialize(doc);
}

module.exports = { cleanIp, lookupCustomer, renderPage };
