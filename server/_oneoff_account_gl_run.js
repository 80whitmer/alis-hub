require('dotenv').config();
// stub the DB so ad-hoc runs never write fake job rows into the real job tables
const dbPath = require.resolve('./db/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { setJobStatus() {}, setItemStatus() {}, syncJobItems() {}, addGLSyncDetail() {} } };
const { runAccountGlSyncJob } = require('./automation/accountGlSyncJob');
const { closeBrowser } = require('./automation/playwright/browser');
const { subscribe } = require('./api/broadcaster');
const payload = require(process.argv[2]);
if (process.env.LIVE === '1') payload.dryRun = false;
(async () => {
  const id = 'adhoc-' + Date.now();
  subscribe(id, { write: (t) => console.log(t.split('\n').filter(Boolean).join(' ')) });
  await runAccountGlSyncJob(id, payload);
  await closeBrowser();
})().catch((e) => { console.error(e); process.exit(1); });
