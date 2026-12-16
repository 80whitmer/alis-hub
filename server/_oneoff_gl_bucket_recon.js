// READ-ONLY recon: where does ALIS let us historically sync the account-level GL
// "buckets" (Primary Deposit, Undeposited Funds, ...)? Only does GET navigations
// and opens dropdowns; never clicks Sync/Save/Submit. Output -> server/gl_recon/
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');

const HOST = 'viva';
const BASE = `https://${HOST}.alisonline.com`;
const START = `${BASE}/Settings/Billing/802?tab=private`; // Hidden Springs
const OUT = path.join(__dirname, 'gl_recon');
fs.mkdirSync(OUT, { recursive: true });

const INTEREST = /migrate|gl|balance|deposit|account|sync/i;
const DANGER = /delete|remove|disable|archive|deactivate|void/i;

async function dumpLinks(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('a, button')).map((a) => ({
      tag: a.tagName,
      text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      href: a.getAttribute('href') || '',
      cls: (a.className || '').toString().slice(0, 60),
      visible: !!(a.offsetWidth || a.offsetHeight),
      row: ((a.closest('tr') || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    }))
  );
}

async function dumpForm(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('input, select, textarea')).map((e) => ({
      tag: e.tagName, type: e.type, id: e.id, name: e.name, disabled: e.disabled,
      value: (e.value || '').slice(0, 60),
      options: e.tagName === 'SELECT' ? Array.from(e.options).map((o) => o.textContent.trim()).slice(0, 40) : undefined,
      label: ((document.querySelector(`label[for="${e.id}"]`) || {}).textContent || '').trim(),
    }))
  );
}

(async () => {
  const page = await newPage();
  const report = { start: START, pages: [] };
  try {
    await ensureLoggedIn(page, START);
    await page.goto(START, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(OUT, '01_billing_private.png'), fullPage: true });

    const tabs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.nav-tabs a, [role="tab"], .tabbable a')).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))
    );
    const headings = await page.evaluate(() => Array.from(document.querySelectorAll('h1,h2,h3,h4,.portlet-title,.caption')).map((h) => h.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 60));
    // open every visible "Options" dropdown so hidden menu items render
    for (const t of await page.locator('.mt-dropdown-btn, .js-dropdown-trigger').all()) {
      await t.click({ force: true, timeout: 1500 }).catch(() => {});
    }
    await page.waitForTimeout(800);
    const links = await dumpLinks(page);
    report.billingPage = { tabs, headings, linkCount: links.length, interesting: links.filter((l) => INTEREST.test(l.text + ' ' + l.href) && !DANGER.test(l.text + ' ' + l.href)) };
    await page.screenshot({ path: path.join(OUT, '02_billing_dropdowns_open.png'), fullPage: true });

    // explicit, read-only GETs of the account-level GL tabs (never follow logout/other links)
    const T = '/Settings/Billing/802/Tabs/Accounts';
    const targets = [
      ['Cash', `${T}/Cash/7582`], ['AR', `${T}/AR/7582`], ['Discounts', `${T}/Discounts/7582`],
      ['Payables', `${T}/Payables/7582`], ['Surcharge', `${T}/Surcharge%20Fees/7582`],
      ['SecurityDeposits', `${T}/Security%20Deposits/7582`], ['GLTab', '/Settings/Billing/Tabs/GL/802'],
      ['BulkSync', '/Settings/Billing/802/Items/Migrate/7582'],
    ];
    for (const [name, href] of targets) {
      const url = BASE + href;
      try {
        await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForTimeout(1500);
        for (const t of await page.locator('.mt-dropdown-btn, .js-dropdown-trigger').all()) await t.click({ force: true, timeout: 1000 }).catch(() => {});
        await page.waitForTimeout(500);
        const file = `03_${name}.png`;
        await page.screenshot({ path: path.join(OUT, file), fullPage: true });
        const links = (await dumpLinks(page)).filter((l) => /migrate|sync|gl|account/i.test(l.text + l.href) && !/logout|punch/i.test(l.href));
        report.pages.push({ name, url, finalUrl: page.url(), shot: file, text: (await page.innerText('body')).replace(/\s+/g, ' ').slice(0, 1500), links, form: await dumpForm(page) });
      } catch (e) { report.pages.push({ name, url, error: e.message }); }
    }
  } catch (e) {
    report.error = e.stack || e.message;
    await page.screenshot({ path: path.join(OUT, 'error.png'), fullPage: true }).catch(() => {});
  } finally {
    fs.writeFileSync(path.join(OUT, 'recon.json'), JSON.stringify(report, null, 2));
    await closeBrowser();
    console.log('done ->', OUT);
  }
})();
