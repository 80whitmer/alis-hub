/**
 * Evaluation answer analysis — "which residents answered X on question Y, and
 * what did that answer cost them in points?" Built for the case where an
 * answer choice was weighted too heavily in the RET (Resident Evaluation Tool),
 * inflating care points → care level → care fee, and the client needs to scope
 * who was affected before deciding how to make it right.
 *
 * Joins three account-wide Export pulls (all already wired in alisApiClient):
 *   - evaluations              → one row per evaluation: ALIS's own carePoints,
 *                                careLevel, fee, status, isMostCurrent
 *   - evaluations/xmlDocuments → retXml: the answers actually chosen (join key:
 *                                retId === residentEvaluationID)
 *   - evaluationConfiguration  → the question/answer catalog with each answer's
 *                                CarePoints weight and each question's
 *                                IncludeInPoints flag
 *
 * Everything here is pure (no I/O) so it can be unit-tested; the job in
 * automation/evalAnswerAnalysisJob.js does the pulls and writes the workbook.
 *
 * Honest limits, surfaced in the output rather than hidden:
 *   - Draft evaluations have no points and no answer detail in the export.
 *   - An evaluation with no matching xmlDocuments row can't be assessed — it is
 *     listed on its own sheet instead of silently dropped.
 *   - The catalog weight is the weight in the config version we have, which may
 *     not be what was in force when an older evaluation was scored. Each row
 *     reconciles our recomputed total against ALIS's own carePoints so a
 *     weight that has changed since shows up as a mismatch.
 *   - Care-level / fee impact after a correction is an ESTIMATE inferred from
 *     the points ranges ALIS has actually assigned to each level in that
 *     community + product type. Where the corrected points land in a gap or an
 *     overlap, the row says "Review" rather than guessing.
 */
const { parseRetAnswerSets } = require('./evaluationScoring');

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const day = (v) => (v ? String(v).slice(0, 10) : '');
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** Accepts YYYY-MM-DD (also M/D/YYYY, which is what people paste out of Excel). undefined = present but unparseable. */
function parseDate(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return undefined;
}

/** Matches a typed query against an id or text: exact id, exact text, then contains (all words). */
function textMatches(query, id, text) {
  const q = norm(query);
  if (!q) return false;
  if (String(id) === String(query).trim()) return true;
  const t = norm(text);
  if (t === q) return true;
  return q.split(' ').every((w) => t.includes(w));
}

/**
 * Finds the question across every config in the catalog. Each config can carry
 * the question under its own id, so the result is per-config. Throws (with
 * candidates listed) when nothing matches, or when one config has two
 * different questions matching — better to stop than to pick one silently.
 * @returns {{ byConfig: {[configId]: string /*questionId*\/}, label: string }}
 */
function resolveQuestion(catalog, query) {
  const byConfig = {};
  const labels = new Set();
  const ambiguous = [];
  for (const [configId, questions] of Object.entries(catalog)) {
    const hits = Object.entries(questions).filter(([qid, q]) => textMatches(query, qid, q.text));
    // An exact id/text match beats looser "contains" hits in the same config.
    const exact = hits.filter(([qid, q]) => String(qid) === String(query).trim() || norm(q.text) === norm(query));
    const use = exact.length ? exact : hits;
    if (use.length > 1) ambiguous.push(...use.map(([qid, q]) => `[${qid}] ${q.text}`));
    if (use.length === 1) {
      byConfig[configId] = use[0][0];
      labels.add(use[0][1].text);
    }
  }
  if (ambiguous.length) {
    throw new Error(`Question "${query}" matches more than one question: ${[...new Set(ambiguous)].slice(0, 8).join(' | ')}. Use more of the wording, or the question's ID in square brackets.`);
  }
  if (!Object.keys(byConfig).length) {
    const sample = new Map();
    for (const questions of Object.values(catalog)) {
      for (const [qid, q] of Object.entries(questions)) if (q.includeInPoints && !sample.has(qid)) sample.set(qid, q.text);
    }
    const words = norm(query).split(' ').filter((w) => w.length > 3);
    const near = [...sample].filter(([, t]) => words.some((w) => norm(t).includes(w))).slice(0, 8);
    const hint = near.length ? ` Closest scored questions: ${near.map(([id, t]) => `[${id}] ${t}`).join(' | ')}.` : '';
    throw new Error(`No question matching "${query}" in this account's evaluation configurations.${hint}`);
  }
  return { byConfig, label: [...labels][0] };
}

/** ids of this question's answers that match `answerQueries` (any of them); null query list = every answer. */
function matchAnswers(question, answerQueries) {
  const ids = Object.keys(question.answers);
  if (!answerQueries.length) return new Set(ids);
  const exact = ids.filter((id) => answerQueries.some((q) => String(id) === String(q).trim() || norm(question.answers[id].text) === norm(q)));
  if (exact.length) return new Set(exact);
  return new Set(ids.filter((id) => answerQueries.some((q) => textMatches(q, id, question.answers[id].text))));
}

/** Σ weight over every answered, scored question (multi-select safe). */
function computeTotal(answerSets, questionCatalog) {
  let total = 0;
  for (const [qid, { answerIds }] of Object.entries(answerSets)) {
    const q = questionCatalog[qid];
    if (!q || !q.includeInPoints) continue;
    for (const aid of answerIds) total += q.answers[aid]?.carePoints || 0;
  }
  return total;
}

/**
 * Observed points ranges per community + product type + care level, from
 * completed evaluations. Used only to ESTIMATE where corrected points would land.
 * @returns {Map<string, Map<string, {min:number,max:number,fees:number[]}>>}
 */
function buildTierTable(evaluations) {
  const table = new Map();
  for (const e of evaluations) {
    const pts = num(e.carePoints);
    if (pts === null || !e.careLevel || e.status !== 'completed') continue;
    const key = `${e.communityId}|${e.residentProductType || ''}`;
    if (!table.has(key)) table.set(key, new Map());
    const levels = table.get(key);
    const lv = levels.get(e.careLevel) || { min: pts, max: pts, fees: [] };
    lv.min = Math.min(lv.min, pts);
    lv.max = Math.max(lv.max, pts);
    const fee = num(e.fee);
    if (fee !== null) lv.fees.push(fee);
    levels.set(e.careLevel, lv);
  }
  return table;
}

/** Most common fee observed for a level (ties → the higher one is not assumed; first mode wins). */
function modalFee(fees) {
  if (!fees.length) return null;
  const counts = new Map();
  for (const f of fees) counts.set(f, (counts.get(f) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

/** Level whose observed range uniquely contains `points`; null when none or several do. */
function estimateLevel(tierTable, communityId, productType, points) {
  const levels = tierTable.get(`${communityId}|${productType || ''}`);
  if (!levels) return null;
  const hits = [...levels.entries()].filter(([, r]) => points >= r.min && points <= r.max);
  if (hits.length !== 1) return null;
  const [level, r] = hits[0];
  return { level, fee: modalFee(r.fees) };
}

/**
 * @param {object} a
 * @param {Array}  a.evaluations  getEvaluations() rows
 * @param {Array}  a.xmlDocs      getEvaluationXmlDocuments() rows
 * @param {object} a.catalog      buildConfigCatalog() result
 * @param {string} a.question     question ID or wording
 * @param {string[]} [a.answers]  answer IDs / wording; empty = any answer
 * @param {'all'|'current'} [a.scope]  every evaluation in range, or each resident's most current only
 * @param {string} [a.startDate] @param {string} [a.endDate]  inclusive, by evaluation date
 * @param {Set<string>|null} [a.communityIds]
 * @param {boolean} [a.currentResidentsOnly]
 * @param {number|null} [a.weightAsScored]  what the answer was actually worth when scored (default: catalog weight)
 * @param {number|null} [a.correctWeight]   what it should have been worth — turns on the overstated/adjusted columns
 */
function analyzeAnswers({
  evaluations, xmlDocs, catalog, question, answers = [], scope = 'all',
  startDate = null, endDate = null, communityIds = null, currentResidentsOnly = false,
  weightAsScored = null, correctWeight = null,
}) {
  const resolved = resolveQuestion(catalog, question);
  const xmlByRetId = new Map(xmlDocs.map((d) => [String(d.retId), d]));
  const tierTable = buildTierTable(evaluations);
  const hasCorrection = correctWeight !== null;

  const inScope = evaluations
    .filter((e) => e.evaluationDate && (e.status === 'completed' || e.status === 'imported' || e.status === 'draft'))
    .filter((e) => (!startDate || day(e.evaluationDate) >= startDate) && (!endDate || day(e.evaluationDate) <= endDate))
    .filter((e) => !communityIds || communityIds.has(String(e.communityId)))
    .filter((e) => scope !== 'current' || e.isMostCurrent)
    .filter((e) => !currentResidentsOnly || /current/i.test(String(e.residentStatus || '')));

  const rows = [];
  const unassessable = [];
  const distribution = new Map(); // answer text → { answerId, weight, evaluations:Set, residents:Set }
  const coverage = { inScope: inScope.length, assessed: 0, answeredQuestion: 0, matched: 0, drafts: 0, noDetail: 0, otherConfig: 0 };
  let reconcileOk = 0;
  let reconcileBad = 0;

  for (const e of inScope) {
    if (e.status === 'draft') { coverage.drafts++; unassessable.push({ e, why: 'Draft — ALIS provides neither points nor answers for drafts' }); continue; }
    const doc = xmlByRetId.get(String(e.residentEvaluationID));
    if (!doc || !doc.retXml) { coverage.noDetail++; unassessable.push({ e, why: 'No answer detail returned by ALIS for this evaluation' }); continue; }

    const configId = String(doc.retConfigurationId);
    const qid = resolved.byConfig[configId];
    const questionCatalog = catalog[configId];
    if (!questionCatalog) { coverage.noDetail++; unassessable.push({ e, why: `Evaluation configuration ${configId} not available` }); continue; }
    if (!qid) { coverage.otherConfig++; continue; } // a form version/type that doesn't carry this question at all
    coverage.assessed++;

    const answerSets = parseRetAnswerSets(doc.retXml);
    const picked = answerSets[qid];
    if (!picked || !picked.answerIds.length) continue;
    coverage.answeredQuestion++;

    const q = questionCatalog[qid];
    const wanted = matchAnswers(q, answers);

    // Distribution covers every answer to the question, matched or not.
    for (const aid of picked.answerIds) {
      const key = q.answers[aid]?.text || `(unknown answer ${aid})`;
      if (!distribution.has(key)) distribution.set(key, { answerId: aid, weight: q.includeInPoints ? (q.answers[aid]?.carePoints || 0) : 0, evaluations: new Set(), residents: new Set() });
      const d = distribution.get(key);
      d.evaluations.add(e.residentEvaluationID);
      d.residents.add(e.residentId);
    }

    const hit = picked.answerIds.filter((aid) => wanted.has(aid));
    if (!hit.length) continue;
    coverage.matched++;

    const catalogWeight = hit.reduce((s, aid) => s + (q.includeInPoints ? (q.answers[aid]?.carePoints || 0) : 0), 0);
    const scoredWeight = weightAsScored !== null ? weightAsScored * hit.length : catalogWeight;
    const computed = computeTotal(answerSets, questionCatalog);
    const alisPoints = num(e.carePoints);
    const reconciles = alisPoints === null ? '' : (computed === alisPoints ? 'Yes' : 'No');
    if (reconciles === 'Yes') reconcileOk++; else if (reconciles === 'No') reconcileBad++;

    const row = {
      resident: e.residentName || '', residentId: e.residentId,
      communityId: e.communityId, community: e.communityName || '',
      productType: e.residentProductType || '', residentStatus: e.residentStatus || '',
      evaluationDate: day(e.evaluationDate), reason: e.reason || '',
      status: e.status === 'completed' ? 'Completed' : 'Imported',
      isMostCurrent: e.isMostCurrent ? 'Yes' : '',
      answer: hit.map((aid) => q.answers[aid]?.text || aid).join('; '),
      catalogWeight, carePoints: alisPoints, computedPoints: computed, reconciles,
      careLevel: e.careLevel || '', fee: num(e.fee),
      evaluationId: e.residentEvaluationID, notes: picked.notes || '',
      overstated: null, adjustedPoints: null, estLevel: '', estFee: null, estFeeChange: null,
    };

    if (hasCorrection && alisPoints !== null) {
      row.overstated = scoredWeight - correctWeight * hit.length;
      row.adjustedPoints = alisPoints - row.overstated;
      const est = estimateLevel(tierTable, e.communityId, e.residentProductType, row.adjustedPoints);
      const same = est && est.level === e.careLevel;
      row.estLevel = est ? (same ? `${est.level} (no change)` : est.level) : 'Review';
      if (est && est.fee !== null && row.fee !== null) { row.estFee = est.fee; row.estFeeChange = est.fee - row.fee; }
    }
    rows.push(row);
  }

  rows.sort((a, b) =>
    a.community.localeCompare(b.community) || a.resident.localeCompare(b.resident)
    || a.residentId - b.residentId || a.evaluationDate.localeCompare(b.evaluationDate)
    || a.evaluationId - b.evaluationId);

  return {
    questionText: resolved.label, rows, unassessable, coverage,
    reconcile: { ok: reconcileOk, bad: reconcileBad },
    distribution: [...distribution.entries()].map(([answer, d]) => ({
      answer, answerId: d.answerId, weight: d.weight, evaluations: d.evaluations.size, residents: d.residents.size,
    })).sort((a, b) => b.evaluations - a.evaluations),
    hasCorrection,
  };
}

/** Per-community rollup for the "By Community" sheet. */
function rollupByCommunity(rows, hasCorrection) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.community)) m.set(r.community, { community: r.community, evaluations: 0, residents: new Set(), currentResidents: new Set(), levelChange: new Set(), review: new Set(), maxOverstated: 0, estFeeChange: 0 });
    const c = m.get(r.community);
    c.evaluations++;
    c.residents.add(r.residentId);
    if (r.isMostCurrent) {
      c.currentResidents.add(r.residentId);
      if (hasCorrection) {
        if (r.estLevel === 'Review') c.review.add(r.residentId);
        else if (r.estLevel && !r.estLevel.endsWith('(no change)')) c.levelChange.add(r.residentId);
        if (r.estFeeChange) c.estFeeChange += r.estFeeChange;
      }
    }
    if (r.overstated && r.overstated > c.maxOverstated) c.maxOverstated = r.overstated;
  }
  return [...m.values()].sort((a, b) => a.community.localeCompare(b.community)).map((c) => ({
    community: c.community, evaluations: c.evaluations, residents: c.residents.size,
    currentResidents: c.currentResidents.size, levelChange: c.levelChange.size, review: c.review.size,
    maxOverstated: c.maxOverstated, estFeeChange: c.estFeeChange,
  }));
}

module.exports = { analyzeAnswers, rollupByCommunity, resolveQuestion, matchAnswers, computeTotal, buildTierTable, estimateLevel, parseDate, norm };
