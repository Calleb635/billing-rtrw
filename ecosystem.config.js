module.exports = {
  apps: [{
    name: process.env.BILLING_PM2_NAME || 'billing-rtrw',
    cwd: __dirname,
    script: 'app-customer.js',
    interpreter: process.env.BILLING_NODE || process.execPath
  }]
};
