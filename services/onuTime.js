'use strict';

const { getSetting } = require('../config/settingsManager');
let cachedZone, formatter;

function displayClock() {
  const zone = getSetting('timezone', 'Asia/Jakarta') || 'Asia/Jakarta';
  if (zone !== cachedZone) {
    formatter = new Intl.DateTimeFormat('id-ID', {
      timeZone: zone, day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    cachedZone = zone;
  }
  return formatter;
}

// Only parse ACS wire values, never localized labels from an earlier rendering.
function timestamp(value) {
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    value = value._value ?? value.$date;
  }
  if (typeof value === 'string') {
    value = value.trim();
    if (/^\d{10}(?:\d{3})?$/.test(value)) value = Number(value);
    else if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value)) return '';
  }
  if (typeof value === 'number') value = value < 1e11 ? value * 1000 : value;
  else if (!(value instanceof Date) && typeof value !== 'string') return '';
  const date = new Date(value);
  return date.getTime() > 0 ? date.toISOString() : '';
}

function formatDeviceTimestamp(value) {
  const iso = timestamp(value);
  return iso ? displayClock().format(new Date(iso)) : '—';
}

function onuTimes(device) {
  const lastInformRaw = timestamp(device._lastInform) || timestamp(device.Events?.Inform)
    || timestamp(device.InternetGatewayDevice?.DeviceInfo?.['1']?.LastInform);
  const updated = timestamp(device._updatedAt);
  // Without a distinct update timestamp, Inform is the last known data update.
  const lastSyncRaw = updated || lastInformRaw;
  const lastInform = formatDeviceTimestamp(lastInformRaw);
  const lastSync = updated ? formatDeviceTimestamp(updated) : lastInform;
  return {lastInformRaw, lastInform, lastSyncRaw, lastSync};
}

module.exports = { onuTimes, formatDeviceTimestamp, timestamp };
