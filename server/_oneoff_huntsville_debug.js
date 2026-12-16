require('dotenv').config();
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');
const { getCommunities } = require('./services/alisApiClient');
const { getPayerAccountId, getBucketRow } = require('./automation/playwright/accountGlPage');
(async () => {
  const roster = await getCommunities('viva');
  console.log('roster:', roster.filter(c => /laurel|huntsville/i.test(c.communityName)).map(c => [c.communityId, c.communityName]));
  const page = await newPage();
  await ensureLoggedIn(page, 'https://viva.alisonline.com/Settings/Billing/803?tab=private');
  for (const cid of [803]) {
    const pid = await getPayerAccountId(page, 'viva', cid, 'Private');
    console.log('cid', cid, 'payerId', pid);
    for (const b of ['Primary Deposit', 'Undeposited Funds']) console.log(b, await getBucketRow(page, 'viva', cid, pid, b));
    await page.goto(`https://viva.alisonline.com/Settings/Billing/${cid}?tab=private`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    console.log('page links:', await page.evaluate(() => Array.from(document.querySelectorAll('a[href*="/Tabs/Accounts/"]')).map(a => a.textContent.trim() + ' ' + a.getAttribute('href'))));
  }
  await closeBrowser();
})().catch(async e => { console.error(e); await closeBrowser(); });
