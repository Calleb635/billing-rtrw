// Read-only equivalents of the monitoring parameters in GACS-Ubuntu-22.04.
// Match numbered CWMP instances actually advertised by the CPE.
const wan = 'InternetGatewayDevice.WANDevice.*.';
const ppp = wan + 'WANConnectionDevice.*.WANPPPConnection.*.';
const wlan = 'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.';
const paths = {
  IPTR069: [wan + 'WANConnectionDevice.*.WANIPConnection.*.ExternalIPAddress', 'Device.IP.Interface.*.IPv4Address.*.IPAddress'],
  PonMac: ['InternetGatewayDevice.DeviceInfo.X_CU_SerialNumber', 'InternetGatewayDevice.LANDevice.*.LANHostConfigManagement.MACAddress'],
  pppoeIP: [ppp + 'ExternalIPAddress', 'Device.PPP.Interface.*.ExternalIPAddress'],
  pppoeMac: [ppp + 'MACAddress'],
  pppoeUsername: [ppp + 'Username', 'Device.PPP.Interface.*.Username'],
  getdeviceuptime: ['InternetGatewayDevice.DeviceInfo.UpTime', 'Device.DeviceInfo.UpTime'],
  getpppuptime: [ppp + 'Uptime', 'Device.PPP.Interface.*.LastChange'],
  getponmode: ['InternetGatewayDevice.DeviceInfo.X_HW_UpPortMode', wan + 'WANCommonInterfaceConfig.WANAccessType'],
  activedevices: [wlan + 'TotalAssociations', wlan + 'WLAN_AssociatedDeviceNumberOfEntries', 'Device.WiFi.AccessPoint.*.AssociatedDeviceNumberOfEntries'],
  RXPower: [
    'InternetGatewayDevice.X_ALU_OntOpticalParam.RXPower',
    ...['X_ZTE-COM_WANPONInterfaceConfig', 'X_GponInterafceConfig', 'X_FH_GponInterfaceConfig',
      'X_CMCC_EponInterfaceConfig', 'X_CMCC_GponInterfaceConfig', 'X_CT-COM_EponInterfaceConfig',
      'X_CT-COM_GponInterfaceConfig', 'X_CU_WANEPONInterfaceConfig.OpticalTransceiver']
      .map(object => wan + object + '.RXPower')
  ],
  gettemp: [
    ...['X_CU_WANEPONInterfaceConfig', 'X_CU_WANGPONInterfaceConfig']
      .map(object => wan + object + '.OpticalTransceiver.Temperature'),
    ...['X_ZTE-COM_WANPONInterfaceConfig', 'X_CMCC_EponInterfaceConfig', 'X_CMCC_GponInterfaceConfig',
      'X_GponInterafceConfig', 'X_CT-COM_EponInterfaceConfig', 'X_CT-COM_GponInterfaceConfig',
      'X_FH_GponInterfaceConfig'].map(object => wan + object + '.TransceiverTemperature')
  ]
};

const TEMP_SLOPE = 0.0038323152437394915;
const TEMP_INTERCEPT = 0.4304470403617273;

function instancePattern(path) {
  return path.replace(/\.\d+(?=\.)/g, '.*').toLowerCase();
}
const monitored = new Set(Object.values(paths).flat().map(path => path.toLowerCase()));
function isGacsReading(path) {
  return monitored.has(instancePattern(path));
}

function virtualReadings(params, row) {
  const index = new Map();
  for (const [path, raw] of Object.entries(params)) {
    const pattern = instancePattern(path);
    if (!monitored.has(pattern) || raw == null) continue;
    const value = String(raw).trim();
    if (!value || /^(?:-|N\/A|null|undefined)$/i.test(value)) continue;
    if (!index.has(pattern)) index.set(pattern, []);
    index.get(pattern).push({ path, value });
  }
  const result = {};
  for (const [alias, patterns] of Object.entries(paths)) {
    const entries = patterns.flatMap(pattern => index.get(pattern.toLowerCase()) || []);
    if (alias === 'activedevices') {
      const counts = new Map();
      for (const { path, value } of entries) {
        const radio = path.slice(0, path.lastIndexOf('.'));
        if (!counts.has(radio) && /^\d+$/.test(value)) counts.set(radio, Number(value));
      }
      if (counts.size) result[alias] = [...counts.values()].reduce((sum, count) => sum + count, 0);
      continue;
    }
    const entry = entries.find(({ value }) => !['IPTR069', 'pppoeIP'].includes(alias) || value !== '0.0.0.0');
    if (!entry) continue;
    let value = entry.value;
    if (alias === 'RXPower') {
      const raw = Number(value);
      if (!Number.isFinite(raw)) continue;
      if (raw > 0 && raw < 65535) value = (10 * Math.log10(raw / 10000)).toFixed(2);
      else if (raw <= -50) value = (raw / 100).toFixed(2);
    }
    if (alias === 'gettemp') {
      const raw = Number(value);
      if (!Number.isFinite(raw)) continue;
      // Use the linear calibration in GACS gettemp for scaled transceiver readings.
      value = raw > 150 ? Math.round(raw * TEMP_SLOPE + TEMP_INTERCEPT) : raw;
    }
    result[alias] = value;
  }
  if (result.pppoeUsername) result.pppoeUsername2 = result.pppoeUsername;
  if (row.manufacturer?.toLowerCase() === 'zioncom' && result.pppoeMac) result.PonMac = result.pppoeMac;
  if (row.serial_number) result.getSerialNumber = row.serial_number;
  return result;
}

module.exports = { isGacsReading, virtualReadings };
