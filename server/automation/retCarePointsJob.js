const fs = require('fs');
const path = require('path');
const { newPage, ensureLoggedIn } = require('./playwright/browser');
const ret = require('./playwright/retPage');
const { matchAnswer } = require('./retMatcher');
const { setJobStatus, setItemStatus, syncJobItems } = require('../db/database');
const { broadcast } = require('../api/broadcaster');

const DATA_DIR = path.join(__dirname, 'data', 'ret-care-points');
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

/**
 * Builds the lookup from the old→new template.
 *   rows: [{ label, oldPoints, newPoints, match? }]
 * Rows with `match` (a case-insensitive fragment of the answer text or its Need) are specific overrides
 * and win over the plain old-value lookup. Rows with 0/blank points or old === new are ignored (they
 * stay as they are). An old value that maps to two different new values is "ambiguous" and is never
 * changed unless an override row covers it.
 */
function buildLookup(rows) {
  const generic = new Map(); // oldKey -> Set(new)
  const overrides = [];
  const labels = new Map();
  const unchanged = new Set(); // values the template deliberately leaves as they are
  for (const r of rows) {
    const o = r2(r.oldPoints), n = r2(r.newPoints);
    if (o > 0 && same(o, n)) unchanged.add(o);
    if (!(o > 0) || !Number.isFinite(n) || same(o, n)) continue;
    if (r.match) { overrides.push({ match: String(r.match).toLowerCase(), o, n, label: r.label }); continue; }
    if (!generic.has(o)) generic.set(o, new Set());
    generic.get(o).add(n);
    labels.set(`${o}>${n}`, (labels.get(`${o}>${n}`) || []).concat(r.label).filter(Boolean));
  }
  const newValues = new Set(Array.from(generic.values()).flatMap((s) => Array.from(s)));
  const chained = Array.from(generic.keys()).filter((o) => newValues.has(o)); // a "new" value that is also an "old" value
  return { generic, overrides, newValues, chained, labels, unchanged };
}

const stems = (t) => new Set(String(t).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4).map((w) => w.slice(0, 5)));
/** Picks the candidate whose sheet labels share the most word-stems with the answer; null if no unique winner. */
function bestByLabel(hay, cands) {
  const h = stems(hay);
  const scored = cands.map((c) => {
    let top = 0, label = '';
    for (const l of c.labels) { const ls = Array.from(stems(l)); const ov = ls.filter((w) => h.has(w)).length; const sc = ov + (ls.length && ov === ls.length ? 10 : 0); if (sc > top) { top = sc; label = l; } }
    return { n: c.n, top, label };
  }).sort((a, b) => b.top - a.top);
  return scored[0].top > 0 && (scored.length < 2 || scored[0].top > scored[1].top) ? scored[0] : null;
}

/** Decide what to do with one answer: { action: 'change'|'skip', newPoints, reason }. */
function decide(answer, lookup) {
  const p = r2(answer.points);
  if (!(p > 0)) return { action: 'skip', reason: 'no points' };
  const hay = `${answer.text} ${answer.need}`.toLowerCase();
  const ov = lookup.overrides.find((x) => same(x.o, p) && hay.includes(x.match));
  if (ov) return { action: 'change', newPoints: ov.n, reason: `override "${ov.match}"` };
  if (!lookup.generic.size) return { action: 'skip', reason: 'override-only run' }; // targeted run: only `match` rows apply, nothing else is touched or flagged
  const set = lookup.generic.get(p);
  if (set && set.size === 1) return { action: 'change', newPoints: Array.from(set)[0], reason: 'old→new template' };
  if (set && set.size > 1) {
    const best = bestByLabel(hay, Array.from(set).map((n) => ({ n, labels: lookup.labels.get(`${p}>${n}`) || [] })));
    if (best) return { action: 'change', newPoints: best.n, reason: `label-matched "${best.label}"` };
  }
  if (set && set.size > 1) return { action: 'skip', reason: `ambiguous: ${p} maps to ${Array.from(set).join(' or ')} — add a "match" override row`, flagged: true };
  if (lookup.unchanged && lookup.unchanged.has(p) && !lookup.newValues.has(p)) return { action: 'skip', reason: 'template leaves this value unchanged' };
  if (lookup.newValues.has(p)) return { action: 'skip', reason: 'already at a new value' };
  return { action: 'skip', reason: 'value not in template', flagged: true };
}

function csvEscape(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }

/**
 * ret-care-points: edit the Care Pts of answer choices in an UNPUBLISHED (draft) Resident Evaluation Tool,
 * driven by an old→new points template. Never publishes. Dry run (default) only reads; it also opens one
 * question's editor read-only and saves a screenshot + HTML to data/ret-care-points/diag_<jobId>/ so the
 * selectors in playwright/retPage.js can be confirmed or fixed.
 *
 * Emits SSE events: job_start | progress | item_start | item_done | item_fail | job_done | job_error
 */
async function runRetCarePointsJob(jobId, payload) {
  const emit = (event, data) => broadcast(jobId, event, data);
  const { companyName, companyHost, toolName, dryRun = true, matchMode = 'name', reportUnmatched = true, createDraft = false, domains: onlyDomains = [], templateFile = 'ret-care-points-payload.json' } = payload;

  let rows = Array.isArray(payload.rows) && payload.rows.length ? payload.rows : null;
  if (!rows) {
    try { rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, path.basename(templateFile)), 'utf8')).rows; }
    catch (e) { rows = null; }
  }
  const tool = toolName || (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, path.basename(templateFile)), 'utf8')).toolName; } catch { return null; } })();

  if (!companyHost || !tool || !rows?.length) {
    const error = 'companyHost, toolName and an old→new points template (rows, or data/ret-care-points/' + templateFile + ') are required.';
    setJobStatus(jobId, 'failed', error);
    emit('job_error', { error });
    return;
  }

  const nameMode = matchMode !== 'value';
  const lookup = buildLookup(rows); // used by value mode only
  /** One decision per answer, in either mode: { action, newPoints, reason, flagged }. */
  const decideFor = (a, domain, q) => {
    if (!nameMode) return decide(a, lookup);
    const m = matchAnswer(a, rows, { domain, question: q.text });
    if (m.label) usedLabels.add(m.label);
    const item = a.need || a.text;
    const meta = { matched: m.label || '', score: m.score ?? '', confidence: m.confidence };
    if (m.action === 'change' && same(a.points, m.newPoints)) { stats0.alreadyAtTarget++; return { action: 'skip', reason: `already at target (${m.newPoints})` }; }
    if (m.action === 'change') {
      const mismatch = m.oldDiffers;
      return { action: 'change', newPoints: m.newPoints, reason: `${m.confidence}: ${m.note}`, ...meta,
        attention: mismatch ? 'mismatch' : '',
        suggest: mismatch ? `Applied the sheet's ${m.newPoints}, but the tool had ${a.points} where the sheet assumed a different starting value — confirm with the client that "${m.label}" is this item and ${m.newPoints} is intended.` : '' };
    }
    if (m.confidence === 'review') return { action: 'skip', reason: m.note, flagged: true, ...meta, attention: 'review', suggest: `Possible match "${m.label}" (${m.score}%) → ${m.newPoints}. If right, add "${item}" as an alias on that template row; if not, add a row for this item.` };
    if (m.confidence === 'ambiguous') return { action: 'skip', reason: m.note, flagged: true, ...meta, attention: 'ambiguous', suggest: 'Two template rows fit equally well with different targets. Add an alias for the right one, or scope the row by domain/question.' };
    if (m.confidence === 'none') return { action: 'skip', reason: m.note, flagged: reportUnmatched, ...meta, attention: reportUnmatched ? 'no-match' : '', suggest: reportUnmatched ? `No row in the template for "${item}" (currently ${a.points}). Add a row with its target, or confirm it should stay as is.` : '' };
    return { action: 'skip', reason: m.note, flagged: !!m.flagged, ...meta };
  };
  /** Iteration metadata copied onto every report row. */
  const ex = (a, d) => ({ attention: d.attention || '', suggest: d.suggest || '', matched: d.matched || '', score: d.score ?? '', confidence: d.confidence || '' });
  const diagDir = path.join(DATA_DIR, `diag_${jobId}`);
  const reportRows = [];
  const usedLabels = new Set();
  let draftCreatedName = null;
  const stats0 = { alreadyAtTarget: 0 };
  const domainResults = [];
  const startedAt = new Date().toISOString();
  let page;

  /** Persists the outcome (JSON for the drawer panel, CSV for download). Safe to call more than once. */
  const writeReport = (status, error) => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const count = (res) => reportRows.filter((r) => r.result === res).length;
    const stats = {
      changed: count('changed'), wouldChange: count('would-change'), flagged: count('flagged'),
      failed: reportRows.filter((r) => /FAILED/.test(r.result)).length, domains: domainResults.length,
      alreadyAtTarget: stats0.alreadyAtTarget,
      needsAttention: reportRows.filter((r) => r.attention).length,
    };
    const partial = onlyDomains.length > 0;
    const templateUnused = nameMode ? rows.filter((r) => r.label && !usedLabels.has(r.label)).map((r) => ({ label: r.label, newPoints: r.newPoints, oldPoints: r.oldPoints ?? '', suggest: partial ? 'Not matched in the domains run — may belong to a domain that was skipped.' : 'No answer in this tool matches this row. If the tool names it differently, add an alias; if the tool does not have the item, ignore.' })) : [];
    fs.writeFileSync(path.join(DATA_DIR, `report_${jobId}.json`), JSON.stringify({
      jobId, status, error: error || null, dryRun, toolName: draftCreatedName || tool, draftCreated: draftCreatedName, sourceTool: draftCreatedName ? tool : null, companyName, startedAt, finishedAt: new Date().toISOString(),
      stats, domains: domainResults, rows: reportRows, templateUnused, matchMode: nameMode ? 'name' : 'value', partial,
      note: 'Draft only — this job never publishes. Review in ALIS, then publish/attach manually.',
    }, null, 2));
    const head = ['domain', 'question', 'answer', 'need', 'old', 'new', 'result', 'attention', 'matched row', 'score', 'suggested action', 'note'];
    fs.writeFileSync(path.join(DATA_DIR, `report_${jobId}.csv`), [head.join(','), ...reportRows.map((r) => [r.domain, r.q, r.answer, r.need, r.old, r.new, r.result, r.attention, r.matched, r.score, r.suggest, r.note].map(csvEscape).join(','))].join('\n'));
  };

  setJobStatus(jobId, 'running');
  emit('progress', { message: `${dryRun ? 'DRY RUN — nothing will be saved. ' : ''}Tool "${tool}" · matching by ${nameMode ? 'item NAME (current value is only a tie-breaker)' : 'current VALUE'} · ${rows.length} template rows.` });
  if (!nameMode && lookup.chained.length) emit('progress', { message: `⚠ ${lookup.chained.length} value(s) are both an old and a new value (${lookup.chained.slice(0, 6).join(', ')}…). Run this only ONCE on a fresh draft — a re-run would raise them again.` });

  try {
    page = await newPage();
    await ensureLoggedIn(page, `https://${companyHost}.alisonline.com/Settings/Evaluations`);
    const opened = await ret.openDraftTool(page, companyHost, tool, { createDraft });
    const builderUrl = opened.url;
    if (opened.created) {
      draftCreatedName = opened.name;
      emit('progress', { message: `Created a new draft from the published tool by clicking Edit: "${opened.name}". Use this name for later runs.` });
    }
    let domains = await ret.listDomains(page);
    if (onlyDomains.length) domains = domains.filter((d) => onlyDomains.includes(d));
    syncJobItems(jobId, domains);
    emit('job_start', { jobId, total: domains.length, company: companyName, dryRun });
    emit('progress', { message: `${domains.length} domains: ${domains.join(', ')}` });

    let changed = 0, planned = 0, flagged = 0, failedQ = 0, probed = false, totalQuestions = 0, sampleSaved = false;

    for (const domain of domains) {
      setItemStatus(jobId, domain, 'running');
      emit('item_start', { name: domain });
      try {
        const { expectedQuestions } = await ret.openDomain(page, domain);
        const questions = await ret.scanQuestions(page);
        totalQuestions += questions.length;
        if (expectedQuestions && expectedQuestions !== questions.length) {
          throw new Error(`Read ${questions.length} questions but the domain rail says ${expectedQuestions} — the page probably had not finished loading. Re-run, or send me the diagnostics.`);
        }
        if (!sampleSaved) {
          const s = questions.flatMap((q) => q.answers).find((a) => a.rightHtml);
          if (s) { sampleSaved = true; fs.mkdirSync(diagDir, { recursive: true }); fs.writeFileSync(path.join(diagDir, 'sample_points_row.html'), s.rightHtml); }
        }
        if (!questions.length) emit('progress', { message: `⚠ ${domain}: no question cards found — selector problem or an empty domain.` });
        let dChanged = 0, dPlanned = 0, dFlag = 0, dFailed = 0;

        for (const q of questions) {
          const plan = q.answers.map((a) => ({ a, d: decideFor(a, domain, q) }));
          for (const { a, d } of plan) if (d.flagged) { dFlag++; reportRows.push({ ...ex(a, d), domain, q: q.text, answer: a.text, need: a.need, old: a.points, new: '', result: 'flagged', note: d.reason }); }
          const todo = plan.filter((x) => x.d.action === 'change');
          if (!todo.length) continue;

          if (dryRun) {
            for (const { a, d } of todo) { dPlanned++; reportRows.push({ ...ex(a, d), domain, q: q.text, answer: a.text, need: a.need, old: a.points, new: d.newPoints, result: 'would-change', note: d.reason }); }
            if (!probed) { // read-only look at one editor so selectors can be verified
              probed = true;
              try {
                await ret.openQuestionEditor(page, q);
                const er = await ret.readEditorRows(page);
                await ret.saveDiagnostics(page, diagDir, `editor_${domain.replace(/\W+/g, '_')}_q${q.number}`);
                emit('progress', { message: `Editor probe (${domain} Q${q.number}): found ${er.length} Care Pts box(es) for ${q.answers.length} answers; values ${er.map((x) => x.value).join(', ')}. Diagnostics saved to ${diagDir}` });
              } catch (e) {
                await ret.saveDiagnostics(page, diagDir, `editor_probe_failed`);
                emit('progress', { message: `Editor probe failed: ${e.message}. Diagnostics saved to ${diagDir}` });
              }
              await page.goto(builderUrl, { waitUntil: 'domcontentloaded' }); await ret.settle(page, 1200);
              await ret.openDomain(page, domain);
            }
            continue;
          }

          // ---- live edit of one question ----
          try {
            await ret.openQuestionEditor(page, q);
            const er = await ret.readEditorRows(page);
            if (er.length !== q.answers.length) throw new Error(`editor shows ${er.length} Care Pts boxes but the question has ${q.answers.length} answers`);
            for (let i = 0; i < er.length; i++) if (!same(er[i].value, q.answers[i].points)) throw new Error(`editor value ${er[i].value} ≠ builder value ${q.answers[i].points} for answer ${i + 1}`);
            for (const { a, d } of todo) { const idx = q.answers.indexOf(a); await ret.setPoints(er[idx].input, d.newPoints); }
            await ret.LOC.saveQuestion(page).click();
            await ret.settle(page, 1500);
            await ret.openDomain(page, domain);
            const after = (await ret.scanQuestions(page)).find((x) => x.id === q.id) || (await ret.scanQuestions(page)).find((x) => x.number === q.number && x.text === q.text); // ALIS re-creates the question on save, so its id changes
            if (!after) throw new Error('question not found after save');
            for (const { a, d } of todo) {
              const idx = q.answers.indexOf(a);
              const ok = after.answers[idx] && same(after.answers[idx].points, d.newPoints);
              reportRows.push({ ...ex(a, d), domain, q: q.text, answer: a.text, need: a.need, old: a.points, new: d.newPoints, result: ok ? 'changed' : 'VERIFY-FAILED', note: ok ? d.reason : `shows ${after.answers[idx]?.points}` });
              if (ok) dChanged++; else { failedQ++; dFailed++; }
            }
          } catch (e) {
            failedQ++; dFailed++;
            await ret.saveDiagnostics(page, diagDir, `fail_${domain.replace(/\W+/g, '_')}_q${q.number}`);
            for (const { a, d } of todo) reportRows.push({ ...ex(a, d), domain, q: q.text, answer: a.text, need: a.need, old: a.points, new: d.newPoints, result: 'FAILED', note: e.message });
            // Reset page state (unsaved editor) before continuing.
            await page.goto(builderUrl, { waitUntil: 'domcontentloaded' }); await ret.settle(page, 1200);
            await ret.openDomain(page, domain);
          }
        }

        changed += dChanged; planned += dPlanned; flagged += dFlag;
        const detail = `${questions.length} questions · ${dryRun ? `${dPlanned} would change` : `${dChanged} changed`} · ${dFlag} flagged${dFailed ? ` · ${dFailed} FAILED` : ''}`;
        domainResults.push({ name: domain, status: dFailed ? 'failed' : 'ok', questions: questions.length, changed: dChanged, wouldChange: dPlanned, flagged: dFlag, failed: dFailed, detail });
        if (dFailed) {
          setItemStatus(jobId, domain, 'failed', detail);
          emit('item_fail', { name: domain, error: detail });
        } else {
          setItemStatus(jobId, domain, 'success', null, { outcome: dryRun ? 'dry-run' : 'updated', detail });
          emit('item_done', { name: domain, status: dryRun ? 'dry-run' : 'updated', detail });
        }
      } catch (err) {
        domainResults.push({ name: domain, status: 'failed', questions: 0, changed: 0, wouldChange: 0, flagged: 0, failed: 0, detail: err.message });
        await ret.saveDiagnostics(page, diagDir, `domain_${domain.replace(/\W+/g, '_')}_error`);
        setItemStatus(jobId, domain, 'failed', err.message);
        emit('item_fail', { name: domain, error: err.message });
      }
    }

    if (!totalQuestions) {
      await ret.saveDiagnostics(page, diagDir, 'no_questions_found');
      throw new Error(`Read ${domains.length} domain(s) but found 0 question cards — the scan selectors need fixing. Diagnostics in ${diagDir}`);
    }
    writeReport('done');
    const csvPath = path.join(DATA_DIR, `report_${jobId}.csv`);
    emit('progress', { message: `Report: ${csvPath}` });
    setJobStatus(jobId, 'done');
    emit('job_done', { jobId, company: companyName, total: domains.length, dryRun, planned, changed, flagged, failed: failedQ, report: csvPath, note: 'Draft only — this job never publishes. Review in ALIS, then publish/attach manually.' });
  } catch (err) {
    if (page) await ret.saveDiagnostics(page, diagDir, 'fatal');
    try { writeReport('failed', err.message); } catch { /* best effort */ }
    setJobStatus(jobId, 'failed', err.message);
    emit('job_error', { error: err.message });
  } finally {
    await page?.context().close().catch(() => {});
  }
}

module.exports = { runRetCarePointsJob, buildLookup, decide };
