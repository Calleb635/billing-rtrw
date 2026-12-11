// Dates here are calendar dates in the billing timezone.
function calculateExpiredAt(startDate, durationDays, periods = 1) {
  const date = new Date(String(startDate).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime())) return null;
  if (durationDays > 0) {
    date.setUTCDate(date.getUTCDate() + Number(durationDays) * periods);
  } else {
    for (let period = 0; period < periods; period++) {
      const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      date.setUTCDate(date.getUTCDate() + days);
    }
  }
  return date.toISOString().slice(0, 10) + ' 23:59:59';
}

module.exports = { calculateExpiredAt };
