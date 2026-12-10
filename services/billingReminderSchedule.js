const PRESETS = [1, 3, 5, 7, 14];
const DAY_MS = 86400000;

function parseReminderDays(presets, custom = '') {
  const selected = presets == null ? [] : [].concat(presets);
  if (typeof custom !== 'string') throw new Error('Isi hari tambahan dengan angka yang dipisahkan koma.');
  if (custom.trim()) selected.push(...custom.split(',').map(value => value.trim()));
  const days = selected.map(value => {
    if (typeof value !== 'string' || !/^(?:H-)?\d{1,3}$/i.test(value)) throw new Error('Gunakan H-1 sampai H-365.');
    const day = Number(value.replace(/^H-/i, ''));
    if (day < 1 || day > 365) throw new Error('Gunakan H-1 sampai H-365.');
    return day;
  });
  return [...new Set(days)].sort((a, b) => a - b);
}

// Calendar dates in the billing timezone. Adding a lead time may cross a month or year.
function shouldRemind(customer, today, days, defaultDueDay) {
  const prepaid = customer.package_billing_type === 'prepaid';
  const schedule = days.length ? days : (prepaid ? [1, 2] : [1]);
  const midnight = Date.UTC(today.year, today.month - 1, today.day);
  if (prepaid) {
    const date = /^(\d{4})-(\d{2})-(\d{2})(?:$|[ T])/.exec(customer.expired_at || '');
    if (!date) return false;
    const expiry = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    return schedule.includes((expiry - midnight) / DAY_MS);
  }
  if (Number(customer.unpaid_count || 0) <= 0) return false;
  const dueDay = Number(customer.isolate_day) || defaultDueDay;
  return schedule.some(daysBefore => new Date(midnight + daysBefore * DAY_MS).getUTCDate() === dueDay);
}

module.exports = { PRESETS, parseReminderDays, shouldRemind };
