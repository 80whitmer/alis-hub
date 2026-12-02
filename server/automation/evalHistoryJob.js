const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { getCommunities, getEvaluations } = require('../services/alisApiClient');
const { resolveCommunity } = require('../services/acuityHistory');
const { setJobStatus, setItemStatus, syncJobItems, getJob } = require('../db/database');
const { broadcast } = require('../api/broadcaster');

/**
 * One-time "evaluation points over time" pull: every evaluation (completed or
 * draft) per resident inside a date range — not just each resident's most
 * recent one, which is all ALIS's own "Resident Evaluation Completion" report
 * shows. Source is the account-wide Export endpoint
 * /v1/export/residents/evaluations, which already returns one row per
 * evaluation with community, product type, reason and ALIS's own carePoints
 * (confirmed live, Dec 2026) — so this is one API call per company, no
 * per-community or per-resident loop.
 *
 * Known data limit: ALIS only computes carePoints once an evaluation is
 * completed. Draft rows come back with carePoints = null, and the
 * evaluations/xmlDocuments endpoint (the only place the raw answers live)
 * omits drafts entirely, so a draft's points can't be sourced — they're left
 * blank and labelled Draft rather than shown as 0.
 *
 * Output is one .xlsx per job (resident-level data → on disk, not the DB,
 * same reasoning as acuityHistoryJob.js). Gitignored.
 */
const REPORTS_ROOT = path.join(__dirname, 'eval-history-reports');

const EXCLUDED_STATUSES = ['canceled', 'cancelled', 'suspended'];
const STATUS_LABEL = { completed: 'Completed', draft: 'Draft', imported: 'Imported' };

const isCancelled = (jobId) => getJob(jobId)?.status === 'failed';
const day = (v) => (v ? String(v).slice(0, 10) : '');
const asArray = (v) => (Array.isArray(v) ? v : (v?.items || []));
const safeFilename = (s) => s.replace(/[^a-z0-9 .\-()]/gi, '_').replace(/\s+/g, ' ').trim();

/** Accepts YYYY-MM-DD (also tolerates M/D/YYYY, which is what people paste out of Excel). */
function parseDate(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return undefined; // present but unparseable
}

/**
 * Pure: raw evaluation export rows → report rows. Exported for testing.
 * Keeps completed/draft/imported evaluations dated inside [startDate, endDate]
 * (placeholder "no_eval" rows have no date and are dropped), optionally
 * limited to a set of community IDs, then orders them community → resident →
 * date and numbers each resident's evaluations so the points trend reads
 * straight down the sheet.
 */
function buildEvalRows(evaluations, { startDate, endDate, communityIds = null }) {
  const rows = evaluations
    .filter((e) => e.evaluationDate && STATUS_LABEL[e.status])
    .filter((e) => day(e.evaluationDate) >= startDate && day(e.evaluationDate) <= endDate)
    .filter((e) => !communityIds || communityIds.has(String(e.communityId)))
    .map((e) => ({
      communityId: e.communityId,
      community: e.communityName || '',
      residentId: e.residentId,
      resident: e.residentName || '',
      productType: e.residentProductType || '',
      residentStatus: e.residentStatus || '',
      evaluationDate: day(e.evaluationDate),
      reason: e.reason || '',
      status: STATUS_LABEL[e.status],
      carePoints: e.carePoints == null ? null : Number(e.carePoints),
      careLevel: e.careLevel || '',
      isMostCurrent: e.isMostCurrent ? 'Yes' : '',
      evaluationId: e.residentEvaluationID,
    }))
    .sort((a, b) =>
      a.community.localeCompare(b.community)
      || a.resident.localeCompare(b.resident)
      || a.residentId - b.residentId
      || a.evaluationDate.localeCompare(b.evaluationDate)
      || a.evaluationId - b.evaluationId);

  const prior = new Map(); // residentId → last row seen (for sequence + change)
  for (const r of rows) {
    const last = prior.get(r.residentId);
    r.sequence = last ? last.sequence + 1 : 1;
    // Change is only meaningful between two scored evaluations — a draft has no points to compare.
    r.pointsChange = last && last.lastPoints != null && r.carePoints != null ? r.carePoints - last.lastPoints : null;
    prior.set(r.residentId, { sequence: r.sequence, lastPoints: r.carePoints != null ? r.carePoints : (last?.lastPoints ?? null) });
  }
  return rows;
}

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A41' } };
function styleHeader(sheet) {
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = HEADER_FILL;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
}

function buildWorkbook(rows, { companyName, startDate, endDate, generatedAt }) {
  const wb = new ExcelJS.Workbook();

  const s = wb.addWorksheet('Evaluations');
  s.columns = [
    { header: 'Resident', key: 'resident', width: 28 },
    { header: 'Resident ID', key: 'residentId', width: 12 },
    { header: 'Community', key: 'community', width: 34 },
    { header: 'Product Type', key: 'productType', width: 13 },
    { header: 'Resident Status', key: 'residentStatus', width: 15 },
    { header: 'Eval #', key: 'sequence', width: 8 },
    { header: 'Eval Date', key: 'evaluationDate', width: 12 },
    { header: 'Eval Reason', key: 'reason', width: 26 },
    { header: 'Eval Status', key: 'status', width: 12 },
    { header: 'Care Points', key: 'carePoints', width: 12 },
    { header: 'Change vs Prior', key: 'pointsChange', width: 15 },
    { header: 'Care Level', key: 'careLevel', width: 14 },
    { header: 'Most Current', key: 'isMostCurrent', width: 12 },
    { header: 'Evaluation ID', key: 'evaluationId', width: 14 },
  ];
  for (const r of rows) {
    const row = s.addRow(r);
    if (r.status === 'Draft') row.getCell('status').font = { italic: true, color: { argb: 'FF9A6700' } };
  }
  styleHeader(s);

  // One line per resident: count + first/latest scored points, handy for a
  // quick "who moved the most" read without pivoting the detail sheet.
  const byResident = new Map();
  for (const r of rows) {
    if (!byResident.has(r.residentId)) byResident.set(r.residentId, { ...r, evaluations: 0, first: null, latest: null });
    const x = byResident.get(r.residentId);
    x.evaluations += 1;
    if (r.carePoints != null) { if (x.first == null) x.first = r.carePoints; x.latest = r.carePoints; }
  }
  const r2 = wb.addWorksheet('Resident Summary');
  r2.columns = [
    { header: 'Resident', key: 'resident', width: 28 },
    { header: 'Resident ID', key: 'residentId', width: 12 },
    { header: 'Community', key: 'community', width: 34 },
    { header: 'Product Type', key: 'productType', width: 13 },
    { header: 'Evaluations in Range', key: 'evaluations', width: 20 },
    { header: 'First Points', key: 'first', width: 12 },
    { header: 'Latest Points', key: 'latest', width: 13 },
    { header: 'Net Change', key: 'net', width: 12 },
  ];
  for (const x of byResident.values()) {
    r2.addRow({ ...x, net: x.first != null && x.latest != null ? x.latest - x.first : null });
  }
  styleHeader(r2);

  const n = wb.addWorksheet('Notes');
  n.columns = [{ header: 'Notes', key: 'text', width: 120 }];
  [
    `${companyName} — evaluations dated ${startDate} through ${endDate}. Generated ${generatedAt}.`,
    'One row per evaluation (Completed, Draft or Imported), not just each resident\'s most recent. Includes residents of every status (current and moved out) — filter the Resident Status column to narrow.',
    'Care Points are ALIS\'s own computed total for the evaluation. ALIS only scores an evaluation once it is completed: Draft evaluations show blank points (not 0) because ALIS does not provide them and the raw answers for drafts are not exposed.',
    'Change vs Prior compares a scored evaluation to that resident\'s previous scored evaluation (within this date range); the first evaluation in the range has no prior, so it is blank even if the resident had earlier evaluations before the start date.',
    'Eval # numbers each resident\'s evaluations within this date range, oldest first.',
  ].forEach((text) => n.addRow({ text }));
  styleHeader(n);

  return wb;
}

/**
 * payload: { companyName, companyHost, communities?: [{name, communityId}],
 *            startDate (YYYY-MM-DD, required), endDate? (defaults to today) }
 * Emits SSE events: job_start | progress | item_start | item_done | item_fail | job_done
 */
async function runEvalHistoryJob(jobId, payload) {
  const { companyName, companyHost, communities = [] } = payload;
  const emit = (event, data) => broadcast(jobId, event, data);
  const fail = (error) => { setJobStatus(jobId, 'failed', error); emit('job_error', { error }); };

  setJobStatus(jobId, 'running');

  if (!companyHost) return fail('ALIS Company Host is required — fill that field in before running the job.');
  const startDate = parseDate(payload.startDate);
  if (!startDate) return fail(startDate === undefined ? `Start Date "${payload.startDate}" isn't a valid date — use YYYY-MM-DD.` : 'Start Date is required (YYYY-MM-DD).');
  const today = new Date().toLocaleDateString('en-CA'); // local date, as the person running this sees it
  const endDate = parseDate(payload.endDate) ?? today;
  if (payload.endDate && parseDate(payload.endDate) === undefined) return fail(`End Date "${payload.endDate}" isn't a valid date — use YYYY-MM-DD.`);
  if (startDate > endDate) return fail(`Start Date ${startDate} is after End Date ${endDate}.`);

  const itemName = companyName?.trim() || companyHost;
  syncJobItems(jobId, [itemName]);
  emit('job_start', { jobId, total: 1, company: companyName });
  setItemStatus(jobId, itemName, 'running');
  emit('item_start', { name: itemName });

  try {
    emit('progress', { message: 'Pulling communities…' });
    const allCommunities = asArray(await getCommunities(companyHost));

    // No communities given → the whole host. Otherwise resolve each (ID or
    // name) and refuse to silently drop one the person typed.
    let communityIds = null;
    const requested = communities.filter((c) => String(c.communityId || '').trim() || (c.name || '').trim());
    if (requested.length) {
      communityIds = new Set();
      const unmatched = [];
      for (const c of requested) {
        const found = resolveCommunity(allCommunities, c);
        if (found) communityIds.add(String(found.communityId));
        else unmatched.push(c.communityId || c.name);
      }
      if (unmatched.length) throw new Error(`No community matching: ${unmatched.join(', ')} on host ${companyHost}. Nothing was pulled — fix or remove those entries and re-run.`);
      emit('progress', { message: `Limited to ${communityIds.size} communit${communityIds.size === 1 ? 'y' : 'ies'}.` });
    }

    emit('progress', { message: 'Pulling evaluations…' });
    let rows = buildEvalRows(asArray(await getEvaluations(companyHost)), { startDate, endDate, communityIds });
    if (!communityIds) {
      // Whole-host run: skip Training and canceled/suspended communities, same convention as the other reports.
      const excluded = new Set(allCommunities
        .filter((c) => (c.communityName || '').toLowerCase().includes('training') || EXCLUDED_STATUSES.includes((c.status || '').toLowerCase()))
        .map((c) => String(c.communityId)));
      rows = rows.filter((r) => !excluded.has(String(r.communityId)));
    }
    if (isCancelled(jobId)) return emit('job_error', { error: 'Job was cancelled.' });
    if (rows.length === 0) throw new Error(`No evaluations found dated ${startDate} through ${endDate}${communityIds ? ' for the selected communities' : ''}.`);

    const outDir = path.join(REPORTS_ROOT, jobId);
    fs.mkdirSync(outDir, { recursive: true });
    const filename = safeFilename(`${itemName} - Evaluation History (${startDate} to ${endDate}).xlsx`);
    const generatedAt = new Date().toISOString();
    await buildWorkbook(rows, { companyName: itemName, startDate, endDate, generatedAt }).xlsx.writeFile(path.join(outDir, filename));

    const communitiesInReport = [...new Set(rows.map((r) => r.community))].sort();
    const stats = {
      evaluations: rows.length,
      completed: rows.filter((r) => r.status === 'Completed').length,
      drafts: rows.filter((r) => r.status === 'Draft').length,
      residents: new Set(rows.map((r) => r.residentId)).size,
      residentsWithMultiple: [...rows.reduce((m, r) => m.set(r.residentId, (m.get(r.residentId) || 0) + 1), new Map()).values()].filter((n) => n > 1).length,
      communities: communitiesInReport.length,
    };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({
      companyName: itemName, companyHost, startDate, endDate, generatedAt, filename, stats, communityNames: communitiesInReport,
    }, null, 2));

    emit('progress', { message: `${stats.evaluations} evaluations for ${stats.residents} residents across ${stats.communities} communities.` });
    setItemStatus(jobId, itemName, 'success');
    emit('item_done', { name: itemName });
    setJobStatus(jobId, 'done');
    emit('job_done', { jobId });
  } catch (err) {
    console.error(`[eval-history:${jobId}] failed:`, err);
    setItemStatus(jobId, itemName, 'failed', err.message);
    emit('item_fail', { name: itemName, error: err.message });
    fail(err.message);
  }
}

module.exports = { runEvalHistoryJob, buildEvalRows, REPORTS_ROOT };
