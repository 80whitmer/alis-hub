require('dotenv').config();
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');
const { createIncidentType } = require('./automation/playwright/incidentTypePage');
const p = require('./automation/data/il-incident-types/il-incident-types-payload.json');
(async () => {
  const page = await newPage();
  const tally = { created: 0, exists: 0, failed: 0 };
  await ensureLoggedIn(page, `https://${p.companyHost}.alisonline.com/Settings/Incidents`);
  for (const type of p.incidentTypes) {
    try {
      const r = await createIncidentType(page, p.companyHost, type, { communities: p.communities, formName: p.formName, formRequired: true, dryRun: false });
      tally[r.status === 'created' ? 'created' : 'exists']++;
      console.log(`OK   [${r.status}] ${type.name} :: ${r.summary}`);
    } catch (e) {
      tally.failed++;
      console.log(`FAIL ${type.name} :: ${e.message.split('\n')[0]}`);
    }
  }
  console.log('DONE', JSON.stringify(tally));
  await closeBrowser();
})();
