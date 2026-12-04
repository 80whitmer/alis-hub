require('dotenv').config();
const path = require('path');
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');
const { createIncidentType } = require('./automation/playwright/incidentTypePage');
const p = require('./automation/data/il-incident-types/il-incident-types-payload.json');
(async () => {
  const page = await newPage();
  try {
    await ensureLoggedIn(page, `https://${p.companyHost}.alisonline.com/Settings/Incidents`);
    const type = p.incidentTypes.find((t) => t.name === 'Behaviors - Independent');
    const r = await createIncidentType(page, p.companyHost, type, {
      communities: p.communities, formName: p.formName, formRequired: true, dryRun: process.env.LIVE !== "1",
      screenshotPath: path.join(__dirname, 'il_dryrun.png'),
    });
    console.log('RESULT', r);
  } catch (e) {
    console.log('FAIL', e.message);
    await page.screenshot({ path: path.join(__dirname, 'il_dryrun_error.png'), fullPage: true }).catch(() => {});
  } finally { await closeBrowser(); }
})();
