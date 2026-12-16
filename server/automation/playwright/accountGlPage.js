/**
 * accountGlPage.js
 * Playwright helpers for the ACCOUNT-LEVEL "Sync Historical GL Records" tool
 * (Billing Settings -> Accounts tabs: Cash / AR / Discounts / Payables /
 * Surcharge Fees / Security Deposits). billingPage.js covers billing-ITEM
 * revenue GL; this covers the per-payer buckets (Primary Deposit, Undeposited
 * Funds, ...). Page shapes confirmed live on Hidden Springs (Dec 2026):
 *   tab:   /Settings/Billing/{cid}/Tabs/Accounts/{Tab}/{payerId}
 *          one row per bucket: hidden input "[n].Title", text input "[n].AccountNumber",
 *          and a link to the bucket's sync page
 *   sync:  /Settings/Billing/{cid}/Accounts/{payerId}/{Tab}/{typeId}?glAccountId=...
 *          #AsOfDate, #CurrentGLAccountNumber (select of codes in history + "Unspecified"),
 *          #NewAccountNumber, Migrate (submit). "Changes are final and cannot be undone."
 */

const BUCKET_TAB = {
  'Primary Deposit': 'Cash', 'Secondary Deposit': 'Cash', 'Tertiary Deposit': 'Cash',
  'Prepayments': 'Cash', 'Undeposited Funds': 'Cash',
  'Accounts Receivable': 'AR', 'Unbilled Accounts Receivable': 'AR',
  'Invoice Discount': 'Discounts',
  'Refund': 'Payables', 'Chargeback': 'Payables',
  'Surcharge Fees': 'Surcharge Fees',
  'Security Deposit 1': 'Security Deposits', 'Security Deposit 2': 'Security Deposits', 'Security Deposit 3': 'Security Deposits',
};

const billingUrl = (host, cid) => `https://${host}.alisonline.com/Settings/Billing/${cid}?tab=private`;

/** Find the payer's numeric account id (e.g. Private -> 7582) from the billing page's payer tabs. */
async function getPayerAccountId(page, host, cid, payerName = 'Private') {
  await page.goto(billingUrl(host, cid), { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('a[href*="/Tabs/Accounts/"]', { timeout: 45000 }).catch(() => {});
  const links = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href*="/Tabs/Accounts/"]')).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))
  );
  const want = payerName.trim().toLowerCase();
  const hit = links.find((l) => l.text.toLowerCase() === want && /\/Tabs\/Accounts\/\d+$/.test(l.href));
  if (!hit) {
    throw new Error(`Payer "${payerName}" not found on Billing Settings for community ${cid}. Payers seen: ${links.filter((l) => /\/Tabs\/Accounts\/\d+$/.test(l.href)).map((l) => l.text).join(', ') || '(none)'}`);
  }
  return hit.href.match(/(\d+)$/)[1];
}

/** Read a bucket row from its tab: current setting + the URL of its Sync Historical GL page. */
async function getBucketRow(page, host, cid, payerId, bucket) {
  const tab = BUCKET_TAB[bucket];
  if (!tab) throw new Error(`Unknown bucket "${bucket}". Known: ${Object.keys(BUCKET_TAB).join(', ')}`);
  const url = `https://${host}.alisonline.com/Settings/Billing/${cid}/Tabs/Accounts/${encodeURIComponent(tab)}/${payerId}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[name$=".Title"]', { state: 'attached', timeout: 30000 });
  const row = await page.evaluate((bucketName) => {
    const title = Array.from(document.querySelectorAll('input[type="hidden"][name$=".Title"]')).find((i) => i.value === bucketName);
    if (!title) return null;
    const tr = title.closest('tr');
    const num = tr && tr.querySelector('input[name$=".AccountNumber"]');
    const a = tr && tr.querySelector('a[href*="/Accounts/"]');
    return { current: num ? num.value.trim() : null, href: a ? a.getAttribute('href') : null };
  }, bucket);
  if (!row) throw new Error(`Bucket "${bucket}" not found on the ${tab} tab`);
  if (!row.href) throw new Error(`No sync link for "${bucket}" on the ${tab} tab`);
  return { tab, current: row.current, syncUrl: `https://${host}.alisonline.com${row.href}` };
}

async function readOptions(page) {
  return page.locator('#CurrentGLAccountNumber').evaluate((sel) =>
    Array.from(sel.options).map((o) => ({ value: o.value, text: (o.textContent || '').trim() }))
  );
}

/**
 * Run ONE historical sync (one old code -> new code) on an open sync page.
 * dryRun fills everything, screenshots, and never clicks Migrate.
 */
async function runMigrate(page, { syncUrl, syncDate, glOld, glNew, dryRun, screenshotPath }) {
  const dropdown = page.locator('#CurrentGLAccountNumber');
  const opts = await readOptions(page);
  const match = opts.find((o) => o.text === String(glOld) || o.value === String(glOld));
  if (!match) throw new Error(`Old code "${glOld}" not in the history dropdown (${opts.map((o) => o.text).join(', ')})`);

  const asOf = page.locator('#AsOfDate');
  await asOf.fill(syncDate); // MM/DD/YYYY
  await page.keyboard.press('Escape').catch(() => {});
  const asOfRead = await asOf.inputValue();
  if (asOfRead.replace(/\D/g, '') !== syncDate.replace(/\D/g, '')) {
    throw new Error(`As Of date did not take: typed "${syncDate}", field shows "${asOfRead}"`);
  }
  await dropdown.selectOption({ value: match.value }, { timeout: 5000 });
  await page.locator('#NewAccountNumber').fill(String(glNew));
  const newRead = await page.locator('#NewAccountNumber').inputValue();
  if (newRead !== String(glNew)) throw new Error(`New code did not take: "${newRead}"`);

  if (screenshotPath) await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
  if (dryRun) return { status: 'dry-run', summary: `${glOld} -> ${glNew} as of ${asOfRead}` };

  await page.locator('button:has-text("Migrate")').first().click();
  await page.waitForTimeout(3000);
  // ALIS answers the submit with a bare JSON page: {"toast":{"category":"SUCCESS","message":"GL Account Migration is queued and will finish shortly"}}
  const body = (await page.locator('body').innerText({ timeout: 3000 }).catch(() => '') || '').trim();
  let toast = null;
  try { toast = JSON.parse(body).toast || null; } catch { /* not the JSON response */ }
  const msg = toast ? toast.message || '' : body.slice(0, 120);
  if (!toast || toast.category !== 'SUCCESS') {
    throw new Error(`Migrate response was not a SUCCESS toast (${body.slice(0, 120) || 'empty'}) - UNVERIFIED, check ALIS before retrying`);
  }
  if (screenshotPath) await page.screenshot({ path: screenshotPath.replace(/\.png$/, '_after.png'), fullPage: true }).catch(() => {});

  // The migration is queued/async and the history dropdown does NOT drop the old code afterwards
  // (confirmed on Hidden Springs: Account Balances showed only 100227 while the dropdown still listed
  // 109500/121003), so the SUCCESS toast is the signal. Verify with the Account Balances report.
  return { status: 'migrated', summary: `${glOld} -> ${glNew} as of ${asOfRead} - queued (${msg}); verify in Account Balances report` };
}

/**
 * Sync one bucket for one community/payer.
 * @param oldCodes codes that are allowed to be migrated (anything else found in
 *   the history is reported but NEVER touched). Only codes actually present in
 *   the dropdown are migrated; none present = already clean (status 'clean').
 */
async function syncAccountBucket(page, { host, communityId, payerId, bucket, glNew, oldCodes, syncDate, dryRun, screenshotBase }) {
  const row = await getBucketRow(page, host, communityId, payerId, bucket);
  if (row.current !== String(glNew)) {
    throw new Error(`ALIS setting for ${bucket} is "${row.current}", expected "${glNew}" - fix the setting first (not changing it from here)`);
  }
  await page.goto(row.syncUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#CurrentGLAccountNumber', { timeout: 30000 });
  const opts = (await readOptions(page)).map((o) => o.text).filter((t) => t && t !== 'Choose One' && t !== 'Unspecified');
  const toMigrate = opts.filter((c) => c !== String(glNew) && oldCodes.includes(c));
  const untouched = opts.filter((c) => c !== String(glNew) && !oldCodes.includes(c));
  const note = untouched.length ? ` | left alone (not in allowed old codes): ${untouched.join(', ')}` : '';
  if (!toMigrate.length) {
    return { status: 'clean', summary: `history has [${opts.join(', ')}]; nothing to migrate to ${glNew}${note}` };
  }
  const done = [];
  for (const [i, glOld] of toMigrate.entries()) {
    if (i > 0) { await page.goto(row.syncUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForSelector('#CurrentGLAccountNumber', { timeout: 30000 }); }
    const r = await runMigrate(page, { syncUrl: row.syncUrl, syncDate, glOld, glNew, dryRun, screenshotPath: screenshotBase ? `${screenshotBase}_${glOld}.png` : null });
    done.push(r.summary);
  }
  return { status: dryRun ? 'dry-run' : 'migrated', summary: done.join('; ') + note };
}

module.exports = { BUCKET_TAB, getPayerAccountId, getBucketRow, syncAccountBucket };
