const path = require('node:path');

module.exports = function registerApkDownloads(app) {
  const file = path.join(__dirname, '..', 'public', 'downloads', 'billing-nusantara.apk');
  app.get('/downloads/billing-nusantara.apk', (req, res) => {
    res.download(file, path.basename(file), {
      cacheControl: false,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'application/vnd.android.package-archive'
      }
    });
  });
};
