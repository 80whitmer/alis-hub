const path = require('path');
const fs = require('fs');
const { newPage, ensureLoggedIn } = require('./playwright/browser');
const { getPayerAccountId, syncAccountBucket, BUCKET_TAB } = require('./playwright/accountGlPage');
const { normalizePayers } = require('./playwright/billingPage');
const { getCommunities } = require('../services/alisApiClient');
const { setJobStatus, setItemStatus, syncJobItems } = require('../db/database');
const { broadcast } = require('../api/broadcaster');

const SHOT_DIR = path.join(__dirname, 'data', 'account-gl-sync', 'shots');
const safe = (s) => String(s).replace(/[^a-z0-9]/gi, '_').slice(0, 50);
const norm = (n) => String(n || '').replace(/[‘’]/g, "'").replace(/[.\s]+/g, ' ').trim().toLowerCase();

/**
 * account-gl-sync: historical sync of ACCOUNT-LEVEL GL buckets (Primary Deposit,
 * Undeposited Funds, ...) per community/payer. Safety rules:
 *  - ALWAYS start with dryRun (default true): fills the form + screenshots, never clicks Migrate.
 *  - the ALIS account setting must already equal gl_new, else the item fails (we never edit settings).
 *  - only codes listed in oldCodes are migrated; any other code in the history is reported, never touched.
 *  - history already clean => 'clean', safe to re-run.
 *
 * Payer types: `payers: ['Private','Medicaid']` at top level or per community (default Private);
 * each payer tab runs the same bucket list. Legacy per-community `payer:'X'` still works.
 *
 * payload: { companyHost, syncDate:'MM/DD/YYYY', dryRun?:true, payers?:[...],
 *   defaultOldCodes?: { 'Primary Deposit':['109500'], 'Undeposited Funds':['121003','109500'] },
 *   communities:[{ name, communityId?, payer?:'Private',
 *     buckets:[{ bucket:'Primary Deposit', gl_new:'100227', oldCodes?:[...] }] }] }
 */
async function runAccountGlSyncJob(jobId, payload) {
  const emit = (event, data) => broadcast(jobId, event, data);
  const { companyHost, syncDate, dryRun = true, communities = [], defaultOldCodes = {} } = payload;

  const fail = (error) => { setJobStatus(jobId, 'failed', error); emit('job_error', { error }); };
  if (!companyHost || !communities.length) return fail('companyHost and at least one community are required.');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(syncDate || '')) return fail('syncDate must be MM/DD/YYYY.');
  for (const c of communities) {
    for (const b of c.buckets || []) {
      if (!BUCKET_TAB[b.bucket]) return fail(`Unknown bucket "${b.bucket}" for ${c.name}.`);
      if (!b.gl_new) return fail(`Missing gl_new for ${c.name} / ${b.bucket}.`);
    }
  }

  // Payer types: per-community `payers` (or legacy `payer`) > top-level `payers` > ['Private'].
  // Each payer tab repeats the community's bucket list. Key stays "Community - Bucket" for a
  // single payer; becomes "Community [Payer] - Bucket" when a community has several.
  const items = communities.flatMap((c) => {
    const payers = normalizePayers(c.payers || c.payer || payload.payers);
    return payers.flatMap((payer) => (c.buckets || []).map((b) => ({
      c, b, payer,
      key: payers.length > 1 ? `${c.name} [${payer}] - ${b.bucket}` : `${c.name} - ${b.bucket}`,
    })));
  });
  syncJobItems(jobId, items.map((i) => i.key));
  setJobStatus(jobId, 'running');
  emit('job_start', { jobId, total: items.length, dryRun });
  emit('progress', { message: `${dryRun ? 'DRY RUN - nothing will be migrated. ' : 'LIVE - migrations are final. '}${items.length} syncs as of ${syncDate}.` });

  // Resolve communityIds by name where not given.
  let roster = null;
  if (communities.some((c) => !c.communityId)) {
    try { roster = await getCommunities(companyHost); }
    catch (err) { return fail(`Could not look up communities on "${companyHost}": ${err.message}`); }
  }
  for (const c of communities) {
    if (c.communityId) continue;
    // Exact name first (only case/whitespace-insensitive); fall back to the looser match, but
    // refuse to guess when it is ambiguous (e.g. ALIS has both "...Huntsville" and "...Huntsville.").
    const exactKey = (n) => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const exact = (roster || []).filter((x) => exactKey(x.communityName) === exactKey(c.name));
    const loose = (roster || []).filter((x) => norm(x.communityName) === norm(c.name));
    const hits = exact.length ? exact : loose;
    if (hits.length === 1) c.communityId = hits[0].communityId;
    else if (hits.length > 1) c.ambiguous = hits.map((x) => `${x.communityId}:${x.communityName}`).join(' | ');
  }

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let page;
  try {
    page = await newPage();
    await ensureLoggedIn(page, `https://${companyHost}.alisonline.com/Settings/Billing/${communities.find((c) => c.communityId)?.communityId || ''}?tab=private`);
  } catch (err) {
    await page?.context().close().catch(() => {});
    return fail(`Login failed: ${err.message}`);
  }

  const tally = { migrated: 0, 'dry-run': 0, clean: 0, failed: 0 };
  const payerCache = {};
  for (const { c, b, key, payer } of items) {
    setItemStatus(jobId, key, 'running');
    emit('item_start', { name: key });
    try {
      if (c.ambiguous) throw new Error(`Community name "${c.name}" matches more than one ALIS community (${c.ambiguous}) - set communityId in the payload`);
      if (!c.communityId) throw new Error(`Community "${c.name}" not found on host "${companyHost}"`);
      const pk = `${c.communityId}|${payer}`;
      payerCache[pk] = payerCache[pk] || await getPayerAccountId(page, companyHost, c.communityId, payer);
      const oldCodes = (b.oldCodes || defaultOldCodes[b.bucket] || []).map(String);
      if (!oldCodes.length) throw new Error(`No oldCodes for ${b.bucket} (set defaultOldCodes or oldCodes) - refusing to guess`);
      const run = () => syncAccountBucket(page, {
        host: companyHost, communityId: c.communityId, payerId: payerCache[pk], bucket: b.bucket,
        glNew: b.gl_new, oldCodes, syncDate, dryRun,
        screenshotBase: path.join(SHOT_DIR, `${jobId.slice(0, 8)}_${safe(c.name)}_${safe(b.bucket)}`),
      });
      let r;
      try { r = await run(); }
      catch (err) {
        // A crashed/closed/stalled browser page must not take down every remaining item:
        // open a fresh logged-in page and retry this item once. (Safe: a failed attempt
        // never reached Migrate unless the error came after the click, which is not retried.)
        if (!/crash|has been closed|Timeout/i.test(err.message) || /Migrate reported/.test(err.message)) throw err;
        await page.context().close().catch(() => {});
        page = await newPage();
        await ensureLoggedIn(page, `https://${companyHost}.alisonline.com/Settings/Billing/${c.communityId}?tab=private`);
        payerCache[pk] = await getPayerAccountId(page, companyHost, c.communityId, payer);
        r = await run();
      }
      tally[r.status] = (tally[r.status] || 0) + 1;
      setItemStatus(jobId, key, 'success', null, { outcome: r.status, detail: r.summary });
      emit('item_done', { name: key, status: r.status, detail: r.summary });
    } catch (err) {
      tally.failed++;
      await page.screenshot({ path: path.join(SHOT_DIR, `error_${jobId.slice(0, 8)}_${safe(key)}.png`), fullPage: true }).catch(() => {});
      setItemStatus(jobId, key, 'failed', err.message);
      emit('item_fail', { name: key, error: err.message });
    }
  }

  await page.context().close().catch(() => {});
  setJobStatus(jobId, 'done');
  emit('job_done', { jobId, total: items.length, syncDate, dryRun, ...tally });
}

module.exports = { runAccountGlSyncJob };
