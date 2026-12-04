/**
 * One-time: disassociate the IL-only communities from every NON-Independent
 * incident type on Settings/Incidents, using ALIS's own bulk
 * "Disassociate Communities" pane.
 *
 *   node _oneoff_il_only_disassociate.js          -> DRY RUN (selects + fills pane, never submits)
 *   LIVE=1 node _oneoff_il_only_disassociate.js   -> submits
 */
require('dotenv').config();
const { newPage, ensureLoggedIn, closeBrowser } = require('./automation/playwright/browser');
const HOST = 'leisurecare';
const LIVE = process.env.LIVE === '1';
const IL_ONLY = ['Fairwinds Rivers Edge', 'Village at Unity', 'Treeo Orem', 'Treeo South Ogden', 'Woodland Terrace', 'Eugene'];
const URL = `https://${HOST}.alisonline.com/Settings/Incidents`;

async function readRows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('tr')).filter((t) => t.querySelector('strong') && t.querySelector('input[name=incidentType]')).map((t) => ({
    id: t.querySelector('input[name=incidentType]').value,
    name: t.querySelector('strong').textContent.trim(),
    text: t.innerText.replace(/\s+/g, ' '),
  })));
}
const isIndependent = (n) => /- Independent$/.test(n);

(async () => {
  const page = await newPage();
  try {
    await ensureLoggedIn(page, URL);
    await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);

    const rows = await readRows(page);
    const targets = rows.filter((r) => !isIndependent(r.name));
    const withIL = targets.filter((r) => IL_ONLY.some((c) => r.text.includes(c)));
    console.log(`Rows: ${rows.length} (${rows.length - targets.length} Independent, ${targets.length} non-Independent)`);
    console.log(`Non-Independent types currently including any IL-only community: ${withIL.length}`);
    // Safety: no Independent type may be selected.
    if (targets.some((r) => isIndependent(r.name))) throw new Error('safety check failed');

    // Tick the non-Independent rows (knockout-bound checkboxes).
    await page.evaluate((ids) => { ids.forEach((id) => { const i = document.querySelector(`input[name=incidentType][value="${id}"]`); if (i && !i.checked) i.click(); }); }, targets.map((r) => r.id));
    const ticked = await page.evaluate(() => document.querySelectorAll('input[name=incidentType]:checked').length);
    if (ticked !== targets.length) throw new Error(`Ticked ${ticked}, expected ${targets.length}`);

    await page.locator('a[href="/Settings/Incidents/BulkDisassociate/Pane"]').click();
    await page.locator('form[name=bulkSetIncidentTypeForm] #FacilityIds').waitFor({ state: 'attached', timeout: 15000 });
    const sel = await page.evaluate((names) => {
      const opts = Array.from(document.querySelectorAll('form[name=bulkSetIncidentTypeForm] #FacilityIds option'));
      const ids = [], missing = [];
      names.forEach((n) => { const m = opts.filter((o) => o.textContent.trim() === n); if (m.length === 1) ids.push(m[0].value); else missing.push(n + '(' + m.length + ')'); });
      if (!missing.length) { $('form[name=bulkSetIncidentTypeForm] #FacilityIds').multiselect('select', ids, true); }
      return { missing, selected: ($('form[name=bulkSetIncidentTypeForm] #FacilityIds').val() || []).length, paneTypes: document.querySelectorAll('form[name=bulkSetIncidentTypeForm] input[name^="IncidentTypeIds"]').length };
    }, IL_ONLY);
    if (sel.missing.length) throw new Error('Communities not found: ' + sel.missing.join(', '));
    console.log(`Pane: ${sel.paneTypes} types, ${sel.selected} communities selected`);
    if (sel.selected !== IL_ONLY.length || sel.paneTypes !== targets.length) throw new Error('pane counts do not match plan');

    const submit = page.locator('form[name=bulkSetIncidentTypeForm] button[type=submit]').first();
    console.log('Submit button:', (await submit.innerText()).trim());
    await page.screenshot({ path: 'il_only_pane.png' });

    if (!LIVE) { console.log('DRY RUN - not submitted.'); return; }
    await submit.click();
    await page.waitForTimeout(5000);
    await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});

    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const after = await readRows(page);
    const still = after.filter((r) => !isIndependent(r.name) && IL_ONLY.some((c) => r.text.includes(c)));
    const indepIntact = after.filter((r) => isIndependent(r.name) && IL_ONLY.every((c) => r.text.includes(c))).length;
    console.log(`AFTER: non-Independent types still with an IL-only community: ${still.length}`);
    console.log(`AFTER: Independent types still holding all 6 IL-only communities: ${indepIntact} of ${after.filter((r) => isIndependent(r.name)).length}`);
    still.forEach((r) => console.log('  STILL', r.name));
  } catch (e) {
    console.log('FAIL', e.message);
    await page.screenshot({ path: 'il_only_error.png' }).catch(() => {});
  } finally { await closeBrowser(); }
})();
