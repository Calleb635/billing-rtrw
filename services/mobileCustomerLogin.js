const { randomBytes, randomInt } = require('node:crypto');

function normalizePhone(value) {
  const digits = String(value || '').replace(/[\s()+.-]/g, '').replace(/^0/, '62').replace(/^8/, '628');
  return /^628\d{7,12}$/.test(digits) ? digits : '';
}

function createLogin({ enabled, customers, send, issue, now = Date.now }) {
  const requests = new Map();
  const limits = new Map();

  return async function login(req, res) {
    const fail = (status, message) => res.status(status).json({ success:false, message });
    const { loginId, challenge, otp } = req.body;
    const id = String(loginId || '').trim();
    const phone = normalizePhone(id);
    const requireOtp = enabled();
    const time = now();
    if (!id || id.length > 128 || (requireOtp && !phone)) {
      return fail(400, 'Masukkan nomor HP yang terdaftar.');
    }
    const matches = customers().filter(c =>
      (phone && normalizePhone(c.phone) === phone) ||
      (!requireOtp && (String(c.id) === id || c.genieacs_tag === id))
    );
    if (matches.length !== 1) return fail(401, 'Data pelanggan tidak ditemukan atau ganda. Hubungi admin.');
    const customer = matches[0];
    if (!requireOtp) {
      if (challenge || otp) return fail(409, 'Pengaturan berubah. Silakan masuk kembali.');
      return issue(customer, res);
    }
    for (const [key, item] of requests) if (item.expires <= time) requests.delete(key);
    if (challenge || otp) {
      const item = requests.get(challenge);
      if (!item || item.phone !== phone || item.id !== customer.id || !item.sent) {
        return fail(401, 'OTP sudah tidak berlaku. Minta kode baru.');
      }
      if (item.code !== otp) {
        if (++item.errors >= 5) requests.delete(challenge);
        return res.json({ success:false, challenge:requests.has(challenge) ? challenge : null,
          message:requests.has(challenge) ? 'OTP salah. Coba lagi.' : 'Batas percobaan tercapai. Minta kode baru.' });
      }
      requests.delete(challenge);
      return issue(customer, res);
    }
    for (const [key, until] of limits) if (until <= time) limits.delete(key);
    if (limits.has(phone) || requests.size >= 5000) return fail(429, 'Tunggu 60 detik sebelum meminta OTP baru.');
    limits.set(phone, time + 60000);
    for (const [key, item] of requests) if (item.id === customer.id) requests.delete(key);
    const key = randomBytes(24).toString('hex');
    const item = { id:customer.id, phone, code:String(randomInt(100000, 1000000)), errors:0, expires:time+300000 };
    requests.set(key, item);
    try {
      item.sent = await send(phone, item.code);
    } catch { item.sent = false; }
    if (!item.sent || !enabled() || !requests.has(key)) {
      requests.delete(key);
      return fail(503, 'OTP gagal dikirim. Periksa layanan WhatsApp dengan admin.');
    }
    return res.json({success:false, challenge:key});
  };
}

module.exports = createLogin;
