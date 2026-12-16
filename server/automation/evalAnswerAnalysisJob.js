const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const {
  getCommunities, getEvaluations, getEvaluationConfigurations, getEvaluationXmlDocuments,
} = require('../services/alisApiClient');
const { resolveCommunity } = require('../services/acuityHistory');
const { buildConfigCatalog } = require('../services/evaluationScoring');
const { analyzeAnswers, rollupByCommunity, parseDate } = require('../services/evalAnswerAnalysis');
const {
  setJobStatus, setItemStatus, syncJobItems, getJob, upsertEvaluationConfigVersion, getEvaluationConfigVersions,
} = require('../db/database');
const { broadcast } = require('../api/broadcaster');

/**
 * "Who answered X on question Y?" — finds every resident whose evaluation
 * carries a given answer to a given RET question, with the points that answer
 * contributed. Built for scoping an over-weighted answer (see
 * services/evalAnswerAnalysis.js for the method and its limits).
 *
 * Output is one .xlsx per job (resident-level data → on disk, not the DB, same
 * as evalHistoryJob.js). Gitignored.
 */
const REPORTS_ROOT = path.join(__dirname, 'eval-answer-reports');
const EXCLUDED_STATUSES = ['canceled', 'cancelled', 'suspended'];

const isCancelled = (jobId) => getJob(jobId)?.status === 'failed';
const asArray = (v) => (Array.isArray(v) ? v : (v?.items || []));
const safeFilename = (s) => s.replace(/[^a-z0-9 .\-()]/gi, '_').replace(/\s+/g, ' ').trim();
const MONEY = '"$"#,##0.00';
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A41' } };

function styleHeader(sheet) {
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = HEADER_FILL;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
}

/** "a; b | c" / newline / array → trimmed non-empty strings. Comma is NOT a separator — answer wording can contain commas. */
function splitList(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(/[;|\n]+/);
  return arr.map((s) => String(s).trim()).filter(Boolean);
}

function optionalNumber(v, label) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`${label} "${v}" isn't a number.`);
  return n;
}

function buildWorkbook(result, ctx) {
  const { rows, hasCorrection } = result;
  const wb = new ExcelJS.Workbook();

  const s = wb.addWorksheet('Affected Evaluations');
  const cols = [
    { header: 'Resident', key: 'resident', width: 28 },
    { header: 'Resident ID', key: 'residentId', width: 12 },
    { header: 'Community', key: 'community', width: 32 },
    { header: 'Product Type', key: 'productType', width: 13 },
    { header: 'Resident Status', key: 'residentStatus', width: 15 },
    { header: 'Eval Date', key: 'evaluationDate', width: 12 },
    { header: 'Eval Reason', key: 'reason', width: 24 },
    { header: 'Eval Status', key: 'status', width: 11 },
    { header: 'Most Current', key: 'isMostCurrent', width: 12 },
    { header: 'Answer Selected', key: 'answer', width: 44 },
    { header: 'Answer Weight (config)', key: 'catalogWeight', width: 16 },
    { header: 'Care Points (ALIS)', key: 'carePoints', width: 14 },
    { header: 'Recomputed Points', key: 'computedPoints', width: 15 },
    { header: 'Reconciles', key: 'reconciles', width: 11 },
    { header: 'Care Level', key: 'careLevel', width: 14 },
    { header: 'Care Fee', key: 'fee', width: 12, style: { numFmt: MONEY } },
  ];
  if (hasCorrection) {
    cols.push(
      { header: 'Points Overstated', key: 'overstated', width: 14 },
      { header: 'Adjusted Points', key: 'adjustedPoints', width: 14 },
      { header: 'Est. Level at Adjusted Points', key: 'estLevel', width: 24 },
      { header: 'Est. Fee at That Level', key: 'estFee', width: 15, style: { numFmt: MONEY } },
      { header: 'Est. Fee Change / Month', key: 'estFeeChange', width: 16, style: { numFmt: MONEY } },
    );
  }
  cols.push(
    { header: 'Evaluation ID', key: 'evaluationId', width: 14 },
    { header: 'Question Notes', key: 'notes', width: 40 },
  );
  s.columns = cols;
  for (const r of rows) {
    const row = s.addRow(r);
    if (r.reconciles === 'No') row.getCell('reconciles').font = { bold: true, color: { argb: 'FF9A6700' } };
    if (hasCorrection && r.estLevel === 'Review') row.getCell('estLevel').font = { bold: true, color: { argb: 'FF9A6700' } };
  }
  styleHeader(s);

  const c = wb.addWorksheet('By Community');
  c.columns = [
    { header: 'Community', key: 'community', width: 34 },
    { header: 'Evaluations Affected', key: 'evaluations', width: 19 },
    { header: 'Residents Affected', key: 'residents', width: 18 },
    { header: 'Affected on Most Current Eval', key: 'currentResidents', width: 26 },
    ...(hasCorrection ? [
      { header: 'Est. Level Change (current)', key: 'levelChange', width: 24 },
      { header: 'Needs Review (current)', key: 'review', width: 20 },
      { header: 'Max Points Overstated', key: 'maxOverstated', width: 20 },
      { header: 'Est. Monthly Fee Change (current)', key: 'estFeeChange', width: 28, style: { numFmt: MONEY } },
    ] : []),
  ];
  const rollup = rollupByCommunity(rows, hasCorrection);
  rollup.forEach((r) => c.addRow(r));
  if (rollup.length > 1) {
    const total = c.addRow({
      community: 'TOTAL',
      evaluations: rollup.reduce((n, r) => n + r.evaluations, 0),
      residents: new Set(rows.map((r) => r.residentId)).size,
      currentResidents: rollup.reduce((n, r) => n + r.currentResidents, 0),
      ...(hasCorrection ? {
        levelChange: rollup.reduce((n, r) => n + r.levelChange, 0),
        review: rollup.reduce((n, r) => n + r.review, 0),
        estFeeChange: rollup.reduce((n, r) => n + r.estFeeChange, 0),
      } : {}),
    });
    total.font = { bold: true };
  }
  styleHeader(c);

  const d = wb.addWorksheet('Answer Distribution');
  d.columns = [
    { header: 'Answer', key: 'answer', width: 60 },
    { header: 'Weight (config)', key: 'weight', width: 15 },
    { header: 'Evaluations', key: 'evaluations', width: 13 },
    { header: 'Residents', key: 'residents', width: 11 },
  ];
  result.distribution.forEach((r) => d.addRow(r));
  styleHeader(d);

  const u = wb.addWorksheet('Could Not Assess');
  u.columns = [
    { header: 'Resident', key: 'resident', width: 28 },
    { header: 'Resident ID', key: 'residentId', width: 12 },
    { header: 'Community', key: 'community', width: 32 },
    { header: 'Eval Date', key: 'date', width: 12 },
    { header: 'Eval Status', key: 'status', width: 12 },
    { header: 'Most Current', key: 'current', width: 12 },
    { header: 'Care Points (ALIS)', key: 'points', width: 16 },
    { header: 'Why', key: 'why', width: 60 },
    { header: 'Evaluation ID', key: 'id', width: 14 },
  ];
  for (const { e, why } of result.unassessable) {
    u.addRow({
      resident: e.residentName || '', residentId: e.residentId, community: e.communityName || '',
      date: String(e.evaluationDate).slice(0, 10), status: e.status, current: e.isMostCurrent ? 'Yes' : '',
      points: e.carePoints ?? null, why, id: e.residentEvaluationID,
    });
  }
  styleHeader(u);

  const cv = result.coverage;
  const n = wb.addWorksheet('Notes');
  n.columns = [{ header: 'Notes', key: 'text', width: 130 }];
  [
    `${ctx.companyName} — evaluation answer analysis. Generated ${ctx.generatedAt}.`,
    `Question: "${result.questionText}"`,
    `Answer filter: ${ctx.answers.length ? ctx.answers.map((a) => `"${a}"`).join(', ') : '(any answer)'}.   Scope: ${ctx.scope === 'current' ? "each resident's most current evaluation only" : 'every evaluation in the date range'}${ctx.startDate ? `, dated ${ctx.startDate}` : ''}${ctx.endDate ? ` through ${ctx.endDate}` : ''}.${ctx.currentResidentsOnly ? ' Current residents only.' : ' Includes residents of every status (current and moved out).'}`,
    `Coverage: ${cv.inScope} evaluations in scope → ${cv.assessed} had answer detail and carry this question, ${cv.answeredQuestion} answered it, ${cv.matched} matched the answer filter. ${cv.drafts} drafts and ${cv.noDetail} evaluations without answer detail are listed on "Could Not Assess" — they may also be affected and should be checked another way. ${cv.otherConfig} evaluations used a form version that doesn't contain this question.`,
    `Reconciliation: for ${result.reconcile.ok + result.reconcile.bad} affected scored evaluations, the points recomputed from the answers and today's question weights ${result.reconcile.bad ? `matched ALIS's own Care Points on ${result.reconcile.ok} and did NOT match on ${result.reconcile.bad}` : 'matched ALIS\'s own Care Points on all of them'}. A mismatch usually means the weights were different when that evaluation was scored (or the evaluation was edited later) — treat the Care Points (ALIS) column as what was actually charged against, and the config weight as indicative.`,
    ...(hasCorrection ? [
      `Correction modelled: answer worth ${ctx.weightAsScored !== null ? ctx.weightAsScored : 'its config weight'} when scored → should be ${ctx.correctWeight}. Points Overstated = that difference × answers selected; Adjusted Points = ALIS Care Points − Points Overstated.`,
      'Est. Level / Fee are ESTIMATES: they use the points range ALIS has actually assigned to each care level (from completed evaluations) in the same community and product type. When adjusted points land in a gap between levels, or in an overlap, the row says "Review" — confirm those against the community\'s care level fee schedule. A new level is not applied by this report; it is only a scoping estimate.',
      'Est. Fee Change / Month is the care-level fee difference per month for that evaluation. It is not an invoiced amount and does not account for how long the resident sat at the wrong level — use the evaluation dates and the next evaluation for each resident to size back-billing.',
    ] : [
      'No corrected weight was supplied, so no point/fee adjustment is modelled. Re-run with "Correct Weight" (and optionally "Weight As Scored") to add Points Overstated, Adjusted Points and an estimated care-level/fee impact.',
    ]),
  ].forEach((text) => n.addRow({ text }));
  styleHeader(n);

  return wb;
}

/**
 * payload: { companyName, companyHost, question (required), answers? (";"-separated),
 *            scope? ('all'|'current'), startDate?, endDate?, communities?: [{name, communityId}],
 *            currentResidentsOnly?, weightAsScored?, correctWeight? }
 * Emits SSE events: job_start | progress | item_start | item_done | item_fail | job_done
 */
async function runEvalAnswerAnalysisJob(jobId, payload) {
  const { companyName, companyHost, communities = [] } = payload;
  const emit = (event, data) => broadcast(jobId, event, data);
  const fail = (error) => { setJobStatus(jobId, 'failed', error); emit('job_error', { error }); };

  setJobStatus(jobId, 'running');

  if (!companyHost) return fail('ALIS Company Host is required — fill that field in before running the job.');
  const question = String(payload.question || '').trim();
  if (!question) return fail('Question is required — paste the question wording (or part of it) or its ID.');

  let startDate; let endDate; let weightAsScored; let correctWeight;
  try {
    startDate = parseDate(payload.startDate);
    if (startDate === undefined) throw new Error(`Start Date "${payload.startDate}" isn't a valid date — use YYYY-MM-DD.`);
    endDate = parseDate(payload.endDate);
    if (endDate === undefined) throw new Error(`End Date "${payload.endDate}" isn't a valid date — use YYYY-MM-DD.`);
    if (startDate && endDate && startDate > endDate) throw new Error(`Start Date ${startDate} is after End Date ${endDate}.`);
    weightAsScored = optionalNumber(payload.weightAsScored, 'Weight As Scored');
    correctWeight = optionalNumber(payload.correctWeight, 'Correct Weight');
    if (weightAsScored !== null && correctWeight === null) throw new Error('Weight As Scored only makes sense together with Correct Weight.');
  } catch (err) {
    return fail(err.message);
  }
  const scope = (payload.mostCurrentOnly === true || payload.mostCurrentOnly === 'true' || payload.scope === 'current') ? 'current' : 'all';
  const answers = splitList(payload.answers);
  const currentResidentsOnly = payload.currentResidentsOnly === true || payload.currentResidentsOnly === 'true';

  const itemName = companyName?.trim() || companyHost;
  syncJobItems(jobId, [itemName]);
  emit('job_start', { jobId, total: 1, company: companyName });
  setItemStatus(jobId, itemName, 'running');
  emit('item_start', { name: itemName });

  try {
    emit('progress', { message: 'Pulling communities…' });
    const allCommunities = asArray(await getCommunities(companyHost));

    let communityIds = null;
    const requested = communities.filter((c) => String(c.communityId || '').trim() || (c.name || '').trim());
    if (requested.length) {
      communityIds = new Set();
      const unmatched = [];
      for (const c of requested) {
        const found = resolveCommunity(allCommunities, c);
        if (found) communityIds.add(String(found.communityId)); else unmatched.push(c.communityId || c.name);
      }
      if (unmatched.length) throw new Error(`No community matching: ${unmatched.join(', ')} on host ${companyHost}. Nothing was pulled — fix or remove those entries and re-run.`);
    } else {
      // Whole host: skip Training and canceled/suspended communities, same convention as the other reports.
      communityIds = new Set(allCommunities
        .filter((c) => !(c.communityName || '').toLowerCase().includes('training') && !EXCLUDED_STATUSES.includes((c.status || '').toLowerCase()))
        .map((c) => String(c.communityId)));
    }

    emit('progress', { message: 'Pulling the question catalog…' });
    const liveConfigs = asArray(await getEvaluationConfigurations(companyHost));
    for (const cfg of liveConfigs) {
      upsertEvaluationConfigVersion(companyHost, cfg.evaluationConfigurationId, {
        version: cfg.evaluationConfigurationVersion, name: cfg.evaluationConfigurationName, xml: cfg.evaluationConfigurationXml,
      });
    }
    // Same combination the single-resident breakdown uses (live + every cached version).
    const catalog = buildConfigCatalog([...liveConfigs, ...getEvaluationConfigVersions(companyHost)]);

    emit('progress', { message: 'Pulling evaluations…' });
    const evaluations = asArray(await getEvaluations(companyHost));
    if (isCancelled(jobId)) return emit('job_error', { error: 'Job was cancelled.' });

    emit('progress', { message: 'Pulling evaluation answers (this is the slow one)…' });
    // No status filter on purpose — status=CurrentResident omitted the newest evaluations (confirmed live Nov 2026).
    const xmlDocs = asArray(await getEvaluationXmlDocuments(companyHost));
    if (isCancelled(jobId)) return emit('job_error', { error: 'Job was cancelled.' });

    emit('progress', { message: 'Matching answers…' });
    const result = analyzeAnswers({
      evaluations, xmlDocs, catalog, question, answers, scope, startDate, endDate,
      communityIds, currentResidentsOnly, weightAsScored, correctWeight,
    });

    const outDir = path.join(REPORTS_ROOT, jobId);
    fs.mkdirSync(outDir, { recursive: true });
    const filename = safeFilename(`${itemName} - Evaluation Answer Analysis.xlsx`);
    const generatedAt = new Date().toISOString();
    await buildWorkbook(result, { companyName: itemName, generatedAt, answers, scope, startDate, endDate, currentResidentsOnly, weightAsScored, correctWeight })
      .xlsx.writeFile(path.join(outDir, filename));

    const residents = new Set(result.rows.map((r) => r.residentId));
    const stats = {
      evaluationsAffected: result.rows.length,
      residentsAffected: residents.size,
      currentlyAffected: new Set(result.rows.filter((r) => r.isMostCurrent).map((r) => r.residentId)).size,
      communities: new Set(result.rows.map((r) => r.community)).size,
      couldNotAssess: result.unassessable.length,
      reconcileMismatches: result.reconcile.bad,
      modelled: result.hasCorrection,
    };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({
      companyName: itemName, companyHost, question: result.questionText, answers, scope, startDate, endDate,
      generatedAt, filename, stats, coverage: result.coverage,
    }, null, 2));

    emit('progress', { message: `${stats.residentsAffected} residents / ${stats.evaluationsAffected} evaluations matched across ${stats.communities} communities; ${stats.couldNotAssess} evaluations could not be assessed.` });
    setItemStatus(jobId, itemName, 'success');
    emit('item_done', { name: itemName });
    setJobStatus(jobId, 'done');
    emit('job_done', { jobId });
  } catch (err) {
    console.error(`[eval-answer-analysis:${jobId}] failed:`, err);
    setItemStatus(jobId, itemName, 'failed', err.message);
    emit('item_fail', { name: itemName, error: err.message });
    fail(err.message);
  }
}

module.exports = { runEvalAnswerAnalysisJob, REPORTS_ROOT };
