/**
 * Service RADIUS Server (Authentication & Accounting UDP Service)
 * Menggunakan SQLite database billing.db & modul radiusPacket
 */
const { verifyMsChap } = require('../utils/msChap');
const dgram = require('dgram');
const { isIPv4 } = require('node:net');

function remoteIPv4(value) {
  const ip = String(value || '').trim();
  return isIPv4(ip) && !['0.0.0.0', '255.255.255.254', '255.255.255.255'].includes(ip) ? ip : '';
}
const db = require('../config/database');
const leases = require('./isolationLeases')(db);
const {shouldIsolate} = require('./autoIsolation');
let lastPoolSync = 0;
function isolationRange() {
  const start=getSetting('radius_isolir_ip_pool_start','10.10.99.2');
  const end=getSetting('radius_isolir_ip_pool_end','10.10.99.254');
  if (getSetting('radius_isolir_action','pool') !== 'pool' ||
      !['1','true'].includes(String(getSetting('radius_isolir_ip_pool_enabled','1'))) ||
      !validIsolationRange(start,end)) return null;
  return [start,end];
}
function isolationUsage() {
  const range=isolationRange();
  if (!range) return null;
  return {...leases.stats(...range), synced:lastPoolSync>0 && Date.now()-lastPoolSync<150000};
}
const { getSetting, saveSettings } = require('../config/settingsManager');
const { logger } = require('../config/logger');
const udp = require('./radiusUdp')(logger);
const {
  CODES,
  ATTR_TYPES,
  MIKROTIK_VENDOR_ID,
  MIKROTIK_VSAS,
  decodePacket,
  encodeResponsePacket,
  verifyChapPassword
} = require('../utils/radiusPacket');

let authSocket = null;
let acctSocket = null;
let isRunning = false;

/**
 * Mencari Secret NAS berdasarkan IP NAS
 */
function getNasSecret(nasIp) {
  const defaultSecret = getSetting('radius_secret', 'secret123');
  const cleanIp = String(nasIp || '').replace(/^::ffff:/, '').trim();
  try {
    const nasRow = db.prepare(`
      SELECT id,secret FROM radius_nas
      WHERE is_active = 1 AND (nasname = ? OR nasname = '0.0.0.0' OR nasname = '0.0.0.0/0')
      ORDER BY CASE WHEN nasname = ? THEN 1 ELSE 2 END ASC, id DESC LIMIT 1
    `).get(cleanIp, cleanIp);

    if (nasRow && nasRow.secret) {
      return {secret:nasRow.secret,source:'NAS #' + nasRow.id};
    }
  } catch (err) {
    logger.error(`[RADIUS] Error getNasSecret: ${err.message}`);
  }
  return {secret:defaultSecret,source:'Global'};
}

/**
 * Mencari data pelanggan / pengguna dari SQLite DB
 */
function findUserCredentials(username) {
  const cleanUsername = String(username || '').trim();
  if (!cleanUsername) return null;

  // 1. Cek tabel customers (pppoe_username atau hotspot_username atau name atau phone)
  try {
    const cust = db.prepare(`
      SELECT c.id, c.router_id, c.name, c.pppoe_username, c.pppoe_password, c.status, c.static_ip, c.pppoe_remote_address, c.isolir_profile, c.package_id,
             c.hotspot_username, c.hotspot_password, c.auto_isolate, c.isolate_day, c.expired_at,
             p.billing_type AS package_billing_type,
             p.name as package_name, p.speed_up, p.speed_down, p.speed_up_upto, p.speed_down_upto
      FROM customers c
      LEFT JOIN packages p ON p.id = c.package_id
      WHERE c.pppoe_username = ? OR c.hotspot_username = ? OR c.name = ? OR c.phone = ?
      ORDER BY 
        CASE 
          WHEN c.pppoe_username = ? THEN 1 
          WHEN c.hotspot_username = ? THEN 2
          ELSE 3 
        END ASC
      LIMIT 1
    `).get(cleanUsername, cleanUsername, cleanUsername, cleanUsername, cleanUsername, cleanUsername);

    if (cust) {
      let secret = '';
      if (cust.pppoe_username === cleanUsername) {
        secret = cust.pppoe_password || '';
      } else if (cust.hotspot_username === cleanUsername) {
        secret = cust.hotspot_password || '';
      } else {
        secret = cust.pppoe_password || cust.hotspot_password || '';
      }

      const staticIp = cleanUsername === cust.pppoe_username
        ? remoteIPv4(cust.pppoe_remote_address) || remoteIPv4(cust.static_ip)
        : remoteIPv4(cust.static_ip);

      return {
        type: 'customer',
        routerId: cust.router_id,
        isolirProfile: cust.isolir_profile,
        pppLogin: cleanUsername === cust.pppoe_username,
        id: cust.id,
        username: cleanUsername,
        secret: secret,
        status: cust.status,
        policy: {id:cust.id, status:cust.status, auto_isolate:cust.auto_isolate,
          isolate_day:cust.isolate_day, expired_at:cust.expired_at, package_billing_type:cust.package_billing_type},
        staticIp: staticIp,
        speedUp: cust.speed_up || 0,
        speedDown: cust.speed_down || 0,
        speedUpUpto: cust.speed_up_upto || 0,
        speedDownUpto: cust.speed_down_upto || 0,
        packageName: cust.package_name || ''
      };
    }
  } catch (err) {
    logger.error(`[RADIUS] Error findUserCredentials customers: ${err.message}`);
  }

  // 2. Cek tabel vouchers (Voucher Hotspot/PPPoE)
  try {
    const voucher = db.prepare(`
      SELECT code, password, profile_name, status FROM vouchers WHERE code = ? LIMIT 1
    `).get(cleanUsername);

    if (voucher) {
      return {
        type: 'voucher',
        id: voucher.code,
        username: voucher.code,
        secret: voucher.password || voucher.code,
        status: voucher.status === 'used' || voucher.status === 'expired' ? 'suspended' : 'active',
        speedUp: 0,
        speedDown: 0,
        speedUpUpto: 0,
        speedDownUpto: 0,
        packageName: voucher.profile_name || ''
      };
    }
  } catch (err) {
    logger.error(`[RADIUS] Error findUserCredentials vouchers: ${err.message}`);
  }

  return null;
}

/**
 * Memproses RADIUS Access-Request (Authentication)
 */
function handleAuthMessage(msg, rinfo, secret) {
  const nasIp = rinfo.address;

  let reqPacket;
  try {
    reqPacket = decodePacket(msg, secret);
  } catch (err) {
    if (err.message.includes("Message-Authenticator")) rinfo.invalidSignature();
    logger.warn(`[RADIUS Auth] Gagal decode paket dari ${nasIp}:${rinfo.port} - ${err.message}`);
    return;
  }

  if (reqPacket.code !== CODES.ACCESS_REQUEST) {
    return;
  }

  const username = reqPacket.parsedAttrs.username || '';

  logger.debug(`[RADIUS Auth] Request dari NAS ${nasIp} untuk user '${username}'`);

  const user = findUserCredentials(username);
  if (!user) {
    logger.warn(`[RADIUS Auth] Reject '${username}' - User tidak ditemukan`);
    sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
    return;
  }

  const attrs = reqPacket.parsedAttrs;
  let authAttrs = [];
  if (attrs.msChallenge || attrs.msResponse || attrs.msResponse2) {
    try {
      authAttrs = verifyMsChap(attrs, username, user.secret);
    } catch (err) {
      logger.error('[RADIUS Auth] Verifikasi MS-CHAP gagal: ' + err.message);
      authAttrs = null;
    }
    if (!authAttrs) {
      logger.warn(`[RADIUS Auth] Reject '${username}' - Verifikasi MS-CHAP gagal`);
      sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
      return;
    }
  } else if (attrs.chapPassword) {
    const challenge = reqPacket.parsedAttrs.chapChallenge || reqPacket.authenticator;
    const isChapValid = verifyChapPassword(reqPacket.parsedAttrs.chapPassword, user.secret, challenge);
    if (!isChapValid) {
      logger.warn(`[RADIUS Auth] Reject '${username}' - Password CHAP salah`);
      sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
      return;
    }
  } else if (reqPacket.parsedAttrs.password !== undefined) {
    const inputPassword = reqPacket.parsedAttrs.password;
    if (inputPassword !== user.secret) {
      logger.warn(`[RADIUS Auth] Reject '${username}' - Password PAP salah`);
      sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
      return;
    }
  } else {
    logger.warn(`[RADIUS Auth] Reject '${username}' - Tidak ada atribut Password (PAP/CHAP/MS-CHAP) pada request`);
    sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
    return;
  }

  const isolirAction = getSetting('radius_isolir_action', 'pool');
  const isolirPool = getSetting('radius_isolir_pool', 'isolir');

  // Only authenticated prepaid customers are evaluated here. No router calls
  // during authentication: the response itself applies the isolation policy.
  if (user.policy?.package_billing_type === 'prepaid' && user.status === 'active' &&
      Number(user.policy.auto_isolate ?? 1) !== 0) {
    const now = db.prepare('SELECT NOW_LOCAL()').pluck().get();
    if (shouldIsolate(user.policy,now)) {
      const changed = db.prepare("UPDATE customers SET status='suspended' WHERE id=? AND status='active' AND COALESCE(auto_isolate,1)<>0").run(user.id);
      if (changed.changes) user.status = 'suspended';
    }
  }

  // Penanganan Status Terisolir / Non-Aktif
  if (['suspended', 'isolir', 'isolated', 'inactive'].includes(String(user.status).trim().toLowerCase())) {
    if (isolirAction === 'reject') {
      logger.warn(`[RADIUS Auth] Reject '${username}' - Status terisolir`);
      sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
      return;
    } else {
      const isolirAttrs = [
        { type: ATTR_TYPES.VENDOR_SPECIFIC, vendorId: MIKROTIK_VENDOR_ID,
          vendorType: MIKROTIK_VSAS.ADDRESS_LIST, value: 'LIST_ISOLIR' },
        { type: ATTR_TYPES.SERVICE_TYPE, value: 2 },
        { type: ATTR_TYPES.FRAMED_PROTOCOL, value: 1 }
      ];

      const isolirRateLimit = getSetting('radius_isolir_rate_limit', '512k/512k');
      const isolirIpPoolEnabled = ['1', 'true'].includes(String(getSetting('radius_isolir_ip_pool_enabled', '1')));
      const isolirIpPoolStart = getSetting('radius_isolir_ip_pool_start', '10.10.99.2');
      const isolirIpPoolEnd = getSetting('radius_isolir_ip_pool_end', '10.10.99.254');

      const isPpp = reqPacket.parsedAttrs.framedProtocol === 1 ||
        (reqPacket.parsedAttrs.framedProtocol === undefined && user.pppLogin);
      const snapshot = isPpp ? findPppSnapshot(nasIp, user, reqPacket.parsedAttrs.nasIp) : null;
      const profile = [user.isolirProfile, isolirPool].find(name => snapshot?.profiles.has(name));
      if (profile) {
        isolirAttrs.push({ type: ATTR_TYPES.VENDOR_SPECIFIC, vendorId: MIKROTIK_VENDOR_ID,
          vendorType: MIKROTIK_VSAS.GROUP, value: profile });
      }

      try {
        if (isolirIpPoolEnabled) {
          const ip = reserveIsolationIp.immediate(username, nasIp, reqPacket.parsedAttrs.callingStationId || '', isolirIpPoolStart, isolirIpPoolEnd, user.routerId, isPpp);
          isolirAttrs.push({ type: ATTR_TYPES.FRAMED_IP_ADDRESS, value: ip, isIp: true });
          logger.debug(`[RADIUS Auth] Isolir '${username}' IP=${ip} NAS=${nasIp}`);
        } else {
          const remote = snapshot?.profiles.get(profile);
          const pool = snapshot?.pools.has(remote) ? remote :
            ((!snapshot || snapshot.pools.has(isolirPool)) ? isolirPool : '');
          if (pool) isolirAttrs.push({ type: ATTR_TYPES.FRAMED_POOL, value: pool });
          else if (!remoteIPv4(remote)) throw new Error('Profil/pool isolir MikroTik tidak menyediakan remote-address');
        }
      } catch (error) {
        logger.warn(`[RADIUS Auth] Reject isolir '${username}': ${error.message}`);
        sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
        return;
      }

      if (isolirRateLimit) {
        isolirAttrs.push({
          type: ATTR_TYPES.VENDOR_SPECIFIC,
          vendorId: MIKROTIK_VENDOR_ID,
          vendorType: MIKROTIK_VSAS.RATE_LIMIT,
          value: isolirRateLimit
        });
      }

      logger.debug(`[RADIUS Auth] Accept (Isolir) '${username}' - Terisolir`);
      sendAuthResponse(CODES.ACCESS_ACCEPT, reqPacket, [...authAttrs, ...isolirAttrs], secret, rinfo);
      return;
    }
  }

  // Hapus dummy auth-* session untuk user ini agar re-dial / re-connect tidak terblokir
  try {
    db.prepare(`
      DELETE FROM radius_accounting
      WHERE username = ? AND nas_ip = ? AND session_id LIKE 'auth-%' AND calling_station_id = ?
    `).run(username, nasIp, reqPacket.parsedAttrs.callingStationId || '');
  } catch (e) {}

  // 3. Cek Batasan Sesi Login Ganda (Simultaneous-Use / Multi-Login)
  const limitSimultaneous = getSetting('radius_limit_simultaneous', '1') === '1';
  if (limitSimultaneous) {
    const activeSession = db.prepare(`
      SELECT COUNT(1) as c FROM radius_accounting
      WHERE username = ? AND status_type IN (1, 3)
        AND session_id NOT LIKE 'auth-%'
        AND NOT (nas_ip = ? AND session_id = ?)
        AND updated_at >= datetime('now', 'localtime', '-15 minutes')
    `).get(username, nasIp, reqPacket.parsedAttrs.acctSessionId || '')?.c || 0;

    if (activeSession >= 1) {
      logger.warn(`[RADIUS Auth] Reject '${username}' - Sesi aktif ganda terdeteksi (User sudah online)`);
      sendAuthResponse(CODES.ACCESS_REJECT, reqPacket, [], secret, rinfo);
      return;
    }
  }

  // Status Aktif -> Access-Accept dengan Atribut Kuota/Speed Limit
  const responseAttrs = [
    { type: ATTR_TYPES.SERVICE_TYPE, value: 2 },
    { type: ATTR_TYPES.FRAMED_PROTOCOL, value: 1 }
  ];

  // Dynamic IP Pool & Static IP Allocation
  const poolMode = String(getSetting('radius_ip_pool_enabled', '1'));
  const profileAddress = poolMode !== '1' && (reqPacket.parsedAttrs.framedProtocol === 1 ||
    (reqPacket.parsedAttrs.framedProtocol === undefined && user.pppLogin));
  const ipPoolEnabled = poolMode === '1';
  const ipPoolStart = getSetting('radius_ip_pool_start', '10.10.10.2');
  const ipPoolEnd = getSetting('radius_ip_pool_end', '10.10.10.254');
  const framedPool = getSetting('radius_framed_pool', ipPoolEnabled ? 'pool-pppoe' : '');

  const routerAddress = profileAddress ? resolvePppAddress(nasIp, user, poolMode === 'router' ? '' : framedPool, reqPacket.parsedAttrs.nasIp) : null;
  let allocatedIp = null;
  if (routerAddress) {
    if (routerAddress.pool) responseAttrs.push({ type: ATTR_TYPES.FRAMED_POOL, value: routerAddress.pool });
    logger.debug(`[RADIUS Auth] PPP '${username}' NAS ${nasIp}: profil=${routerAddress.group || '(default server)'} pool=${routerAddress.pool || '(remote-address profil)'}`);
  } else if (user.staticIp) {
    responseAttrs.push({ type: ATTR_TYPES.FRAMED_IP_ADDRESS, value: user.staticIp, isIp: true });
    responseAttrs.push({ type: ATTR_TYPES.FRAMED_IP_NETMASK, value: '255.255.255.255', isIp: true });
  } else if (ipPoolEnabled && ipPoolStart && ipPoolEnd) {
    allocatedIp = allocateDynamicIp(username, ipPoolStart, ipPoolEnd, nasIp);
    if (allocatedIp) {
      responseAttrs.push({ type: ATTR_TYPES.FRAMED_IP_ADDRESS, value: allocatedIp, isIp: true });
      responseAttrs.push({ type: ATTR_TYPES.FRAMED_IP_NETMASK, value: '255.255.255.255', isIp: true });
      logger.debug(`[RADIUS Auth] Dynamic IP '${allocatedIp}' dialokasikan untuk '${username}'`);
    } else if (framedPool) {
      responseAttrs.push({ type: ATTR_TYPES.FRAMED_POOL, value: framedPool });
    }
  } else if (poolMode !== 'router' && framedPool) {
    responseAttrs.push({ type: ATTR_TYPES.FRAMED_POOL, value: framedPool });
  }

  // Atribut Rate Limit (Mikrotik-Rate-Limit) & Mikrotik-Group (Profile)
  const defaultRateLimit = getSetting('radius_default_rate_limit', '5M/10M');
  const rateLimitStr = formatRateLimit(user.speedUp, user.speedDown, defaultRateLimit, user.speedUpUpto || 0, user.speedDownUpto || 0);
  if (rateLimitStr) {
    responseAttrs.push({
      type: ATTR_TYPES.VENDOR_SPECIFIC,
      vendorId: MIKROTIK_VENDOR_ID,
      vendorType: MIKROTIK_VSAS.RATE_LIMIT,
      value: rateLimitStr
    });
    logger.debug(`[RADIUS Auth] Rate-limit '${rateLimitStr}' dikirim untuk '${username}'`);
  }

  // Kirimkan nama paket / profile ke MikroTik via Mikrotik-Group hanya jika diset & valid
  const sendGroup = getSetting('radius_send_group', '0') === '1';
  const group = routerAddress ? routerAddress.group : (sendGroup ? user.packageName : '');
  if (group) {
    responseAttrs.push({
      type: ATTR_TYPES.VENDOR_SPECIFIC,
      vendorId: MIKROTIK_VENDOR_ID,
      vendorType: MIKROTIK_VSAS.GROUP,
      value: String(group).trim()
    });
  }

  logger.debug(`[RADIUS Auth] Accept '${username}' - Berhasil diautentikasi`);

  // Record instant online session entry upon Access-Accept
  try {
    const authSessionId = `auth-${Date.now()}-${username}`;
    db.prepare(`
      INSERT INTO radius_accounting (
        username, nas_ip, framed_ip, session_id, status_type,
        calling_station_id, updated_at
      ) VALUES (?, ?, ?, ?, 1, ?, NOW_LOCAL())
    `).run(
      username,
      nasIp,
      profileAddress ? '' : user.staticIp || allocatedIp || '',
      authSessionId,
      reqPacket.parsedAttrs.callingStationId || ''
    );
  } catch (e) { logger.warn("[RADIUS] Gagal mencatat sesi awal: " + e.message); }

  sendAuthResponse(CODES.ACCESS_ACCEPT, reqPacket, [...authAttrs, ...responseAttrs], secret, rinfo);
}

function sendAuthResponse(code, reqPacket, attributes, secret, rinfo) {
  const proxy = reqPacket.attributes.filter(a => a.type === 33);
  const encode = (decision,attrs) => encodeResponsePacket({
    code:decision, identifier:reqPacket.identifier,
    requestAuthenticator:reqPacket.authenticator,
    attributes:[...attrs,...proxy], secret
  });
  let packet;
  try {
    packet = encode(code,attributes);
    if (packet.length > 4096) throw Error('Respons melebihi 4096 byte');
  } catch (err) {
    logger.error('[RADIUS Auth] Atribut respons tidak valid: ' + err.message);
    // Do not silently time out or accept without the configured policy.
    packet = encode(CODES.ACCESS_REJECT,[]);
    if (packet.length > 4096) throw err;
  }
  rinfo.reply(packet);
}

/**
 * Memproses RADIUS Accounting-Request
 */
function handleAcctMessage(msg, rinfo, secret) {
  const nasIp = rinfo.address;

  let reqPacket;
  try {
    reqPacket = decodePacket(msg, secret);
  } catch (err) {
    logger.warn(`[RADIUS Acct] Gagal decode paket dari ${nasIp}:${rinfo.port} - ${err.message}`);
    return;
  }

  if (reqPacket.code !== CODES.ACCOUNTING_REQUEST) {
    return;
  }
  // RFC 2866 §3. Check the NAS signature before changing any session or lease.
  const crypto = require('node:crypto');
  const expected = crypto.createHash('md5').update(msg.subarray(0,4))
    .update(Buffer.alloc(16)).update(msg.subarray(20,msg.readUInt16BE(2)))
    .update(secret).digest();
  if (!crypto.timingSafeEqual(expected, reqPacket.authenticator)) {
    rinfo.invalidSignature();
    logger.warn('[RADIUS Acct] Tanda tangan Accounting tidak cocok. Periksa secret NAS.');
    return;
  }

  const {
    username = '',
    acctStatusType = 1,
    acctSessionId = '',
    framedIp = '',
    acctInputOctets = 0,
    acctOutputOctets = 0,
    acctInputGigawords = 0,
    acctOutputGigawords = 0,
    acctSessionTime = 0,
    acctTerminateCause = 0,
    callingStationId = '',
    calledStationId = ''
  } = reqPacket.parsedAttrs;

  if (username && acctSessionId) {
    try {
      // Accounting reports the address negotiated by PPP, including addresses from a local router pool.
      // An interim or stop without an address must preserve the IP of this particular session.
      let effectiveFramedIp = remoteIPv4(framedIp);

      // Upsert ke radius_accounting
      const stmt = db.prepare(`
        INSERT INTO radius_accounting (
          username, nas_ip, framed_ip, session_id, status_type,
          input_octets, output_octets, input_gigawords, output_gigawords,
          session_time, terminate_cause, calling_station_id, called_station_id,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW_LOCAL())
      `);

      // Cek apakah session_id sudah ada
      const existing = db.prepare(`SELECT id FROM radius_accounting WHERE nas_ip = ? AND session_id = ? AND username = ? ORDER BY id DESC LIMIT 1`).get(nasIp, acctSessionId, username);
      if (existing) {
        db.prepare(`
          UPDATE radius_accounting SET
            status_type = CASE WHEN status_type = 2 AND ? = 3 THEN 2 ELSE ? END,
            framed_ip = COALESCE(NULLIF(?, ''), framed_ip),
            input_octets = ?,
            output_octets = ?,
            input_gigawords = ?,
            output_gigawords = ?,
            session_time = ?,
            terminate_cause = ?,
            updated_at = NOW_LOCAL()
          WHERE id = ?
        `).run(
          acctStatusType, acctStatusType,
          effectiveFramedIp,
          acctInputOctets,
          acctOutputOctets,
          acctInputGigawords,
          acctOutputGigawords,
          acctSessionTime,
          acctTerminateCause,
          existing.id
        );
      } else {
        // Hapus entri auth-* dummy lama dan tutup sesi aktif lama untuk user ini
        try {
          if (acctStatusType === 1 || acctStatusType === 3) {
            if (!effectiveFramedIp) {
              const pending = db.prepare(`SELECT framed_ip FROM radius_accounting
                WHERE username = ? AND nas_ip = ? AND session_id LIKE 'auth-%' AND calling_station_id = ?
                  AND (session_id LIKE 'auth-iso-%' OR updated_at >= datetime(NOW_LOCAL(), '-1 minute'))
                ORDER BY id DESC LIMIT 1`).get(username, nasIp, callingStationId);
              effectiveFramedIp = remoteIPv4(pending?.framed_ip);
            }
            db.prepare(`DELETE FROM radius_accounting WHERE username = ? AND nas_ip = ? AND session_id LIKE 'auth-%' AND calling_station_id = ?`).run(username, nasIp, callingStationId);
            db.prepare(`
              UPDATE radius_accounting SET status_type = 2, terminate_cause = 1, updated_at = NOW_LOCAL()
              WHERE username = ? AND nas_ip = ? AND session_id != ? AND status_type IN (1, 3)
                AND updated_at < datetime('now', 'localtime', '-15 minutes')
            `).run(username, nasIp, acctSessionId);
          }
        } catch (e) {}

        stmt.run(
          username, nasIp, effectiveFramedIp, acctSessionId, acctStatusType,
          acctInputOctets, acctOutputOctets, acctInputGigawords, acctOutputGigawords,
          acctSessionTime, acctTerminateCause, callingStationId, calledStationId
        );
      }

      const range = isolationRange();
      if (range) leases.accounting(username,nasIp,callingStationId,acctSessionId,acctStatusType,effectiveFramedIp,...range);

      // Hitung total bytes termasuk Gigawords (untuk sesi > 4GB)
      const totalBytesIn = (acctInputGigawords * 4294967296) + acctInputOctets;
      const totalBytesOut = (acctOutputGigawords * 4294967296) + acctOutputOctets;

      // Catat sampel pemakaian ke customer_usage jika terdaftar di customers
      try {
        const cust = db.prepare(`SELECT id FROM customers WHERE pppoe_username = ? OR name = ? LIMIT 1`).get(username, username);
        if (cust) {
          const now = new Date();
          const month = now.getMonth() + 1;
          const year = now.getFullYear();
          db.prepare(`
            INSERT INTO customer_usage (customer_id, period_month, period_year, bytes_in, bytes_out, updated_at)
            VALUES (?, ?, ?, ?, ?, NOW_LOCAL())
            ON CONFLICT(customer_id, period_month, period_year) DO UPDATE SET
              bytes_in = MAX(customer_usage.bytes_in, excluded.bytes_in),
              bytes_out = MAX(customer_usage.bytes_out, excluded.bytes_out),
              updated_at = NOW_LOCAL()
          `).run(cust.id, month, year, totalBytesIn, totalBytesOut);
        }
      } catch (e) {}
    } catch (err) {
      logger.error(`[RADIUS Acct] Gagal simpan accounting: ${err.message}`);
    }
  }

  // Kirim Accounting-Response
  try {
    const resBuf = encodeResponsePacket({
      code: CODES.ACCOUNTING_RESPONSE,
      identifier: reqPacket.identifier,
      requestAuthenticator: reqPacket.authenticator,
      attributes: reqPacket.attributes.filter(a => a.type === 33),
      secret
    });
    rinfo.reply(resBuf);
  } catch (err) {
    logger.error(`[RADIUS Acct] Gagal me-reply Accounting-Response: ${err.message}`);
  }
}

/**
 * Menjalankan Server RADIUS (UDP Auth & Acct)
 */
// Read router configuration outside the UDP request path.
let pppConfigTimer = null;
let pppRouterConfigs = new Map();

function radiusRouters(mikrotik) {
  const configured = mikrotik.getAllRouters();
  if (configured.length) return configured.filter(router => Number(router.is_active));
  const host = getSetting('mikrotik_host', '');
  return host && getSetting('mikrotik_user','') ? [{ id: 'settings_json', host, is_active: 1 }] : [];
}

function startPppConfigRefresh() {
  const snapshots = pppRouterConfigs;
  let busy = false;
  async function refresh() {
    if (busy || (String(getSetting('radius_ip_pool_enabled', '1')) === '1' &&
        getSetting('radius_isolir_action', 'pool') === 'reject')) return;
    busy = true;
    try {
      const mikrotik = require('./mikrotikService');
      const routers = radiusRouters(mikrotik);
      const range = isolationRange();
      const started = Date.now();
      const round = await Promise.all(routers.map(async router => {
        try {
          const config = await mikrotik.getRadiusPppAddressConfig(router.id, !!range);
          const {active,...profileConfig} = config;
          snapshots.set(router.id, { ...profileConfig, host: router.host, updated: Date.now() });
          return {router,rows:active};
        } catch (error) {
          logger.warn(`[RADIUS] Tidak dapat membaca profil/pool router #${router.id}: ${error.message}`);
          return {router,rows:null};
        }
      }));
      if (range && snapshots===pppRouterConfigs) {
        lastPoolSync = leases.reconcile(round,...range,started) ? Date.now() : 0;
      }
    } catch (error) {
      logger.warn(`[RADIUS] Gagal membaca daftar router: ${error.message}`);
    } finally {
      busy = false;
    }
  }
  refresh();
  pppConfigTimer = setInterval(refresh, 60000);
  pppConfigTimer.unref();
}

function findPppSnapshot(nasIp, user, nasAddress) {
  const configs = [...pppRouterConfigs.values()];
  const snapshot = configs.find(row => row.host === nasIp) ||
    configs.find(row => row.host === nasAddress) || pppRouterConfigs.get(user.routerId) ||
    pppRouterConfigs.get('settings_json');
  return snapshot && Date.now() - snapshot.updated <= 180000 ? snapshot : null;
}

function resolvePppAddress(nasIp, user, fallbackPool, nasAddress) {
  const snapshot = findPppSnapshot(nasIp, user, nasAddress);
  const fallback = String(fallbackPool || '').trim();
  if (!snapshot) {
    return { group: '', pool: fallback };
  }
  const packageName = String(user.packageName || '').trim();
  const group = snapshot.profiles.has(packageName) ? packageName : '';
  const remote = String(snapshot.profiles.get(group || snapshot.defaultProfile) || '').trim();
  if (snapshot.pools.has(remote)) return { group, pool: remote };
  if (remoteIPv4(remote)) return { group, pool: '' }; // RouterOS applies the profile address.
  if (fallback && snapshot.pools.has(fallback)) return { group, pool: fallback };
  const defaultRemote = snapshot.profiles.get(snapshot.defaultProfile);
  return { group, pool: snapshot.pools.has(defaultRemote) ? defaultRemote : '' };
}

let lastError = '';
let pending = Promise.resolve();
function serialize(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

function ports(auth, acct) {
  const read = (value, label) => {
    const n = Number(value);
    if (!/^\d+$/.test(String(value)) || !Number.isInteger(n) || n < 1 || n > 65535) {
      throw new Error('Port UDP ' + label + ' harus antara 1 dan 65535.');
    }
    return n;
  };
  const a = read(auth, 'Auth');
  const b = read(acct, 'Accounting');
  if (a === b) throw new Error('Port Auth dan Accounting harus berbeda.');
  return [a, b];
}

function listen(socket, port, label, handler) {
  return new Promise((resolve, reject) => {
    function failed(err) {
      const reason = err.code === 'EADDRINUSE' ? 'port sudah dipakai proses lain'
        : err.code === 'EACCES' ? 'izin ditolak' : err.message;
      reject(new Error(label + ' UDP ' + port + ': ' + reason + ' (' + err.code + ')'));
    }
    socket.once('error', failed);
    socket.on('message', (msg, peer) => {
      if (!isRunning || (socket !== authSocket && socket !== acctSocket)) return;
      udp.handle(socket,label,msg,peer,getNasSecret(peer.address),handler);
    });
    socket.bind(port, '0.0.0.0', () => {
      socket.off('error', failed);
      try { socket.setRecvBufferSize(1024 * 1024); } catch { /* OS default */ }
      socket.on('error', err => logger.error('[RADIUS] ' + label + ' UDP ' + port + ': ' + err.message));
      resolve();
    });
  });
}

async function closeSockets() {
  isRunning = false;
  udp.reset();
  lastPoolSync = 0;
  clearInterval(pppConfigTimer);
  pppConfigTimer = null;
  pppRouterConfigs = new Map();
  const sockets = [authSocket, acctSocket].filter(Boolean);
  authSocket = acctSocket = null;
  await Promise.all(sockets.map(socket => new Promise((resolve, reject) => {
    try { socket.close(resolve); } catch (err) {
      if (err.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING') resolve();
      else reject(err);
    }
  })));
}

async function activate() {
  lastError = '';
  try {
    const [auth, acct] = ports(getSetting('radius_auth_port', 1812), getSetting('radius_acct_port', 1813));
    const range = isolationRange();
    if (range) leases.seed(...range);
    authSocket = dgram.createSocket('udp4');
    await listen(authSocket, auth, 'Auth', handleAuthMessage);
    acctSocket = dgram.createSocket('udp4');
    await listen(acctSocket, acct, 'Accounting', handleAcctMessage);
    isRunning = true;
    startPppConfigRefresh();
    logger.info('[RADIUS] Aktif pada UDP Auth ' + auth + ' dan Accounting ' + acct);
    return getStatus();
  } catch (err) {
    lastError = err.message;
    await closeSockets();
    throw err;
  }
}

function start() {
  return serialize(() => isRunning ? getStatus() : activate());
}

function stop() {
  return serialize(async () => {
    await closeSockets();
    lastError = '';
  });
}

function restart(settings) {
  return serialize(async () => {
    if (settings) {
      ports(settings.radius_auth_port, settings.radius_acct_port);
      if (!saveSettings(settings)) throw new Error('Tidak dapat menulis settings.json.');
    } else if (getSetting('radius_enabled', '0') !== '1') {
      throw new Error('Pilih Aktif dan simpan pengaturan RADIUS terlebih dahulu.');
    }
    await closeSockets();
    lastError = '';
    return getSetting('radius_enabled', '0') === '1' ? activate() : getStatus();
  });
}

/**
 * Format Mikrotik-Rate-Limit string dari nilai kecepatan paket.
 * 
 * PENTING: Format MikroTik Rate-Limit menggunakan perspektif CLIENT:
 * - RX (Receive) = Download = Data yang DITERIMA client dari internet
 * - TX (Transmit) = Upload = Data yang DIKIRIM client ke internet
 * 
 * Format standar: "rx-rate/tx-rate" atau lebih lengkap dengan burst:
 * "rx-rate/tx-rate rx-burst/tx-burst rx-threshold/tx-threshold burst-time"
 * 
 * Contoh: "10M/5M" = Download 10Mbps / Upload 5Mbps
 * Contoh burst: "10M/5M 20M/10M 10M/5M 8" = CIR 10M/5M, Burst 20M/10M, Threshold 10M/5M, Time 8s
 * 
 * @param {number} upVal - Kecepatan UPLOAD dalam Kbps (TX)
 * @param {number} downVal - Kecepatan DOWNLOAD dalam Kbps (RX)
 * @param {string} defaultVal - Nilai default jika speed tidak valid
 * @param {number} uptoUp - Burst UPLOAD dalam Kbps (TX-burst)
 * @param {number} uptoDown - Burst DOWNLOAD dalam Kbps (RX-burst)
 * @returns {string} Format MikroTik Rate-Limit: "rx-rate/tx-rate" atau dengan burst
 */
function formatRateLimit(upVal, downVal, defaultVal = '5M/10M', uptoUp = 0, uptoDown = 0) {
  function parseSpeed(v) {
    if (!v) return 0;
    const str = String(v).trim().toLowerCase();
    // Jika sudah dalam Kbps mentah (angka tanpa satuan — dari DB yang menyimpan dalam Kbps)
    if (str.endsWith('m')) return Math.round(parseFloat(str) * 1000);
    if (str.endsWith('k')) return Math.round(parseFloat(str));
    const num = parseFloat(str) || 0;
    return num;
  }

  function kbpsToStr(kbps) {
    if (kbps <= 0) return null;
    if (kbps >= 1000 && kbps % 1000 === 0) return `${kbps / 1000}M`;
    return `${kbps}k`;
  }

  const upKbps = parseSpeed(upVal);      // Client Upload -> Router RX
  const downKbps = parseSpeed(downVal);  // Client Download -> Router TX

  if (upKbps <= 0 || downKbps <= 0) {
    return defaultVal;
  }

  // Format MikroTik RouterOS: rx-rate/tx-rate (Upload/Download)
  const rxStr = kbpsToStr(upKbps);    // rx-rate = Upload (client to router)
  const txStr = kbpsToStr(downKbps);  // tx-rate = Download (router to client)

  // Tambahkan burst rate jika tersedia (format: rx/tx rx-burst/tx-burst rx-threshold/tx-threshold burst-time)
  const uptoUpKbps = parseSpeed(uptoUp);      // Burst Upload
  const uptoDownKbps = parseSpeed(uptoDown);  // Burst Download

  if (uptoUpKbps > 0 && uptoDownKbps > 0 && (uptoUpKbps > upKbps || uptoDownKbps > downKbps)) {
    const rxBurstStr = kbpsToStr(uptoUpKbps);
    const txBurstStr = kbpsToStr(uptoDownKbps);
    
    // Threshold default 50% dari burst, waktu burst 8 detik
    const rxThresholdStr = kbpsToStr(Math.round(uptoUpKbps * 0.5));
    const txThresholdStr = kbpsToStr(Math.round(uptoDownKbps * 0.5));
    
    return `${rxStr}/${txStr} ${rxBurstStr}/${txBurstStr} ${rxThresholdStr}/${txThresholdStr} 8`;
  }

  // Format standar: rx/tx (Upload/Download)
  return `${rxStr}/${txStr}`;
}

function ipToInt(ip) {
  if (!ip) return 0;
  return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;
}

function intToIp(int) {
  return [
    (int >>> 24) & 255,
    (int >>> 16) & 255,
    (int >>> 8) & 255,
    int & 255
  ].join('.');
}

function validIsolationRange(start, end) {
  return Boolean(remoteIPv4(start) && remoteIPv4(end) && ipToInt(start) <= ipToInt(end) &&
    Number(start.split('.')[0]) > 0 && Number(end.split('.')[0]) < 224 &&
    !(ipToInt(start) <= 0x7fffffff && ipToInt(end) >= 0x7f000000));
}

const reserveIsolationIp = db.transaction((username, nasIp, station, start, end, router, ppp) => {
  if (!validIsolationRange(start, end)) throw new Error('Rentang IPv4 isolir tidak valid');
  const ip = leases.reserve(username,nasIp,station,start,end,router,ppp,
    blocked => allocateDynamicIp(username,start,end,nasIp,station,blocked));
  db.prepare(`DELETE FROM radius_accounting WHERE username=? AND nas_ip=? AND calling_station_id=?
    AND session_id LIKE 'auth-iso-%'`).run(username, nasIp, station);
  db.prepare(`INSERT INTO radius_accounting
    (username, nas_ip, framed_ip, session_id, status_type, calling_station_id, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, NOW_LOCAL())`).run(username, nasIp, ip, 'auth-iso-' + require('node:crypto').randomUUID(), station);
  return ip;
});

function allocateDynamicIp(username, startIpStr, endIpStr, nasIp, station = null, blocked = null) {
  try {
    const startInt = ipToInt(startIpStr);
    const endInt = ipToInt(endIpStr);
    if (!startInt || !endInt || startInt > endInt) return null;

    // Direct check if user has active session with framed_ip within requested pool range
    const userSession = !blocked && db.prepare(`
      SELECT framed_ip FROM radius_accounting
      WHERE username = ? AND nas_ip = ? AND (? IS NULL OR calling_station_id = ?)
        AND status_type IN (1, 3) AND framed_ip IS NOT NULL AND framed_ip != ''
      ORDER BY id DESC LIMIT 1
    `).get(username, nasIp, station, station);
    if (userSession && userSession.framed_ip) {
      const sessInt = ipToInt(userSession.framed_ip);
      if (sessInt >= startInt && sessInt <= endInt) {
        return userSession.framed_ip;
      }
    }

    const assignedRows = db.prepare(`
      SELECT framed_ip FROM radius_accounting
      WHERE status_type IN (1, 3) AND framed_ip IS NOT NULL AND framed_ip != ''
    `).all();
    const usedIps = new Set(assignedRows.map(r => r.framed_ip));

    for (const ip of blocked || db.prepare('SELECT ip FROM radius_isolation_leases').pluck().all()) usedIps.add(ip);

    let hash = 0;
    for (let i = 0; i < username.length; i++) {
      hash = (hash * 31 + username.charCodeAt(i)) >>> 0;
    }
    const range = (endInt - startInt + 1);
    const preferredInt = startInt + (hash % range);
    const preferredIp = intToIp(preferredInt);

    if (!usedIps.has(preferredIp)) {
      return preferredIp;
    }

    for (let current = startInt; current <= endInt; current++) {
      const candidateIp = intToIp(current);
      if (!usedIps.has(candidateIp)) {
        return candidateIp;
      }
    }
  } catch (err) {
    logger.error(`[RADIUS Dynamic IP] Error allocating IP: ${err.message}`);
  }
  return null;
}

function getStatus() {
  return {
    enabled: getSetting('radius_enabled', '0') === '1',
    running: isRunning,
    udp: udp.stats(),
    lastError,
    authPort: parseInt(getSetting('radius_auth_port', 1812), 10) || 1812,
    acctPort: parseInt(getSetting('radius_acct_port', 1813), 10) || 1813,
    secret: getSetting('radius_secret', 'secret123'),
    isolationUsage: isolationUsage(),
    isolirAction: getSetting('radius_isolir_action', 'pool'),
    isolirPool: getSetting('radius_isolir_pool', 'isolir'),
    isolirRateLimit: getSetting('radius_isolir_rate_limit', '512k/512k'),
    isolirIpPoolEnabled: ['1', 'true'].includes(String(getSetting('radius_isolir_ip_pool_enabled', '1'))),
    isolirIpPoolStart: getSetting('radius_isolir_ip_pool_start', '10.10.99.2'),
    isolirIpPoolEnd: getSetting('radius_isolir_ip_pool_end', '10.10.99.254'),
    limitSimultaneous: getSetting('radius_limit_simultaneous', '1') === '1',
    defaultRateLimit: getSetting('radius_default_rate_limit', '5M/10M'),
    ipPoolEnabled: String(getSetting('radius_ip_pool_enabled', '1')) === '1',
    ipPoolStart: getSetting('radius_ip_pool_start', '10.10.10.2'),
    ipPoolEnd: getSetting('radius_ip_pool_end', '10.10.10.254'),
    framedPool: getSetting('radius_framed_pool', '')
  };
}

function getOnlineSessions() {
  try {
    return db.prepare(`
      SELECT ra.*, c.name as customer_name, c.router_id as customer_router_id
      FROM radius_accounting ra
      LEFT JOIN customers c ON c.id = COALESCE(
        (SELECT id FROM customers WHERE pppoe_username = ra.username LIMIT 1),
        (SELECT id FROM customers WHERE name = ra.username LIMIT 1))
      WHERE ra.status_type IN (1, 3)
        AND ra.updated_at >= datetime(NOW_LOCAL(), '-24 hours')
      ORDER BY ra.updated_at DESC, ra.id DESC
    `).all();
  } catch (e) {
    logger.warn('[RADIUS] Gagal membaca sesi Accounting: ' + e.message);
    return [];
  }
}

const retryAfter = new Map();
async function getOnlineSessionsWithAddresses(warnings = []) {
  const sessions = getOnlineSessions();
  if (getSetting('radius_enabled', '0') !== '1') return sessions;
  const mikrotik = require('./mikrotikService');
  const configured = mikrotik.getAllRouters();
  const routers = configured.length ? configured.filter(r => Number(r.is_active)) :
    (getSetting('mikrotik_user', '') ? radiusRouters(mikrotik) : []);
  if (!routers.length) return sessions;

  const snapshots = await Promise.all(routers.map(async router => {
    const key = router.id + ':' + router.host;
    let timer;
    try {
      if (retryAfter.get(key) > Date.now()) return null;
      const rows = await Promise.race([
        mikrotik.readRadiusPppActive(router.id),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('timeout')), 6500);
        })
      ]);
      retryAfter.delete(key);
      return rows;
    } catch {
      retryAfter.set(key, Date.now() + 60000);
      logger.warn('[RADIUS] Gagal membaca sesi PPP router #' + router.id);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }));
  if (snapshots.includes(null)) warnings.push('Sebagian router tidak dapat dibaca. Sesi router tersebut mengikuti data Accounting terakhir.');

  const customers = new Map();
  for (const c of db.prepare("SELECT name, pppoe_username, router_id FROM customers WHERE pppoe_username <> ''").all()) {
    customers.set(JSON.stringify([c.router_id,c.pppoe_username]), c.name);
  }
  const now = db.prepare('SELECT NOW_LOCAL() AS stamp').get().stamp;
  const station = value => String(value || '').replace(/[:-]/g,'').toUpperCase();
  const byUser = new Map();
  for (const session of sessions) {
    if (!byUser.has(session.username)) byUser.set(session.username, []);
    byUser.get(session.username).push(session);
  }
  const hosts = new Set(routers.map(r => r.host));
  const matched = new Set();
  const result = [];
  for (const [i,rows] of snapshots.entries()) {
    if (!rows) continue;
    const router = routers[i];
    for (const row of rows) {
      if (!row.name || (row.service && row.service !== 'pppoe')) continue;
      const flag = String(row.radius ?? '').toLowerCase();
      const confirmed = ['true','yes','1'].includes(flag);
      if (!confirmed && flag !== '') continue;
      const ip = remoteIPv4(row.address);
      const mac = station(row['caller-id']);
      const candidates = (byUser.get(row.name) || []).filter(s => !matched.has(s) &&
        (s.nas_ip === router.host || (!hosts.has(s.nas_ip) &&
          (String(s.customer_router_id) === String(router.id) || (routers.length === 1 && !s.customer_router_id)))) &&
        (!mac || !s.calling_station_id || mac === station(s.calling_station_id)));
      const current = candidates.find(s => row['session-id'] && row['session-id'] === s.session_id) ||
        candidates.find(s => ip && ip === s.framed_ip && !s.session_id.startsWith('auth-')) ||
        (candidates.length === 1 ? candidates[0] : candidates.find(s => !s.session_id.startsWith('auth-'))) ||
        candidates[0];
      if (!current && !confirmed) continue;
      if (current) {
        matched.add(current);
        for (const pending of candidates) {
          if (pending.session_id.startsWith('auth-') && pending.nas_ip === current.nas_ip &&
              station(pending.calling_station_id) === station(current.calling_station_id)) matched.add(pending);
        }
      }
      result.push({
        ...current, username:row.name, nas_ip:current?.nas_ip || router.host,
        customer_name:customers.get(JSON.stringify([router.id,row.name])) ||
          customers.get(JSON.stringify([null,row.name])) || current?.customer_name,
        framed_ip:ip || current?.framed_ip, updated_at:now, live:true,
        uploadBytes:row.uploadBytes, downloadBytes:row.downloadBytes,
        live_uptime:row.uptime, router_only:!current
      });
    }
  }
  return result.concat(sessions.filter(s => !matched.has(s)));
}

function getAccountingLogs(limit = 100) {
  try {
    return db.prepare(`
      SELECT * FROM radius_accounting
      ORDER BY id DESC LIMIT ?
    `).all(limit);
  } catch (e) {
    return [];
  }
}

async function disconnectSession(username, sessionId, nasIp) {
  try {
    const mikrotikSvc = require('./mikrotikService');
    
    // 1. Clear session entry from radius_accounting database table
    if (sessionId) {
      db.prepare(`
        UPDATE radius_accounting
        SET status_type = 2, updated_at = NOW_LOCAL()
        WHERE session_id = ? OR (username = ? AND status_type IN (1, 3))
      `).run(sessionId, username);
    } else {
      db.prepare(`
        UPDATE radius_accounting
        SET status_type = 2, updated_at = NOW_LOCAL()
        WHERE username = ? AND status_type IN (1, 3)
      `).run(username);
    }

    // 2. Disconnect active session from MikroTik via API
    let routerId = null;
    if (nasIp) {
      const r = db.prepare('SELECT id FROM routers WHERE host = ?').get(nasIp);
      if (r) routerId = r.id;
    }
    
    await mikrotikSvc.kickPppoeUser(username, routerId);
    return true;
  } catch (err) {
    logger.error(`[RADIUS Disconnect] Error disconnecting user '${username}': ${err.message}`);
    return false;
  }
}

module.exports = {
  validIsolationRange,
  start,
  stop,
  restart,
  getStatus,
  getOnlineSessions,
  getOnlineSessionsWithAddresses,
  getAccountingLogs,
  disconnectSession
};
