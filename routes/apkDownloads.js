const path = require('node:path');

module.exports = function registerApkDownloads(app) {
  const file = path.join(__dirname, '..', 'public', 'downloads', 'billing-nusantara-1.2.13.apk');
  const urls = [
    '/downloads/billing-nusantara-1.2.13.apk',
    '/downloads/billing-nusantara.apk',
    '/download/app', '/download/apk',
    '/downloads/billing-rtrw.apk', '/download/billing-rtrw.apk',
    '/downloads/AlijayaCustomer.apk', '/download/AlijayaCustomer.apk'
  ];
  app.get(urls, (req, res) => {
    res.download(file, path.basename(file), {
      cacheControl: false,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'application/vnd.android.package-archive'
      }
    });
  });
};
