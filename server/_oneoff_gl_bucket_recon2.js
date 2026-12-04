// READ-ONLY follow-up: full-page Cash tab + the per-account row links. No submits.
require('dotenv').config();
const fs = require('fs'); const path = require('path');
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');
const BASE = 'https://viva.alisonline.com'; const OUT = path.join(__dirname, 'gl_recon');
(async () => {
  const page = await newPage(); const rep = {};
  try {
    await ensureLoggedIn(page, `${BASE}/Settings/Billing/802?tab=private`);
    await page.goto(`${BASE}/Settings/Billing/802?tab=private`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    await page.locator('a:has-text("Cash")').first().click({ timeout: 5000 }).catch((e) => rep.cashClickErr = e.message);
    await page.waitForTimeout(2500);
    for (const t of await page.locator('.mt-dropdown-btn, .js-dropdown-trigger').all()) await t.click({ force: true, timeout: 800 }).catch(() => {});
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '04_cash_full.png'), fullPage: true });
    rep.cashLinks = await page.evaluate(() => Array.from(document.querySelectorAll('a')).filter(a => /Accounts\/7582\/Cash|Migrate/.test(a.getAttribute('href')||'') && !/Revenue\/Migrate/.test(a.getAttribute('href'))).map(a => ({ text: a.textContent.trim(), href: a.getAttribute('href'), visible: !!(a.offsetWidth||a.offsetHeight), row: (a.closest('tr')||a.closest('li')||{textContent:''}).textContent.replace(/\s+/g,' ').trim().slice(0,80) })));
    rep.pages = [];
    for (const href of ['/Settings/Billing/802/Accounts/7582/Cash/11790?glAccountId=23280', '/Settings/Billing/802/Accounts/7582/Cash/11798?glAccountId=23281']) {
      await page.goto(BASE + href, { waitUntil: 'networkidle' }); await page.waitForTimeout(1200);
      const shot = `05_${href.split('/').pop().replace(/\W/g,'_')}.png`;
      await page.screenshot({ path: path.join(OUT, shot), fullPage: true });
      rep.pages.push({ href, shot, text: (await page.innerText('body')).replace(/\s+/g,' ').slice(0,1200),
        form: await page.evaluate(() => Array.from(document.querySelectorAll('input,select,button')).map(e => ({ tag:e.tagName, type:e.type, id:e.id, name:e.name, text:(e.textContent||'').trim().slice(0,40), options: e.tagName==='SELECT'?Array.from(e.options).map(o=>o.textContent.trim()).slice(0,15):undefined }))) });
    }
  } catch (e) { rep.error = e.stack; } finally { fs.writeFileSync(path.join(OUT, 'recon2.json'), JSON.stringify(rep, null, 2)); await closeBrowser(); }
})();
