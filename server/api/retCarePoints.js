const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const DATA_DIR = path.join(__dirname, '..', 'automation', 'data', 'ret-care-points');

/** jobIds are UUIDs — reject anything else before it touches the filesystem. */
function file(jobId, ext) {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  return path.join(DATA_DIR, `report_${jobId}.${ext}`);
}

/** Minimal RFC-4180 parser, only used for runs that predate the JSON report. */
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// GET /api/ret-care-points/:jobId — the persisted outcome of a run
router.get('/:jobId', (req, res) => {
  try {
    const json = file(req.params.jobId, 'json');
    if (json && fs.existsSync(json)) return res.json(JSON.parse(fs.readFileSync(json, 'utf8')));
    const csv = file(req.params.jobId, 'csv');
    if (csv && fs.existsSync(csv)) { // legacy run: rebuild rows from the CSV
      const [, ...lines] = parseCsv(fs.readFileSync(csv, 'utf8'));
      const rows = lines.filter((r) => r.length >= 7).map(([domain, q, answer, need, old, nw, result, note]) => ({ domain, q, answer, need, old: Number(old), new: nw === '' ? '' : Number(nw), result, note }));
      const count = (re) => rows.filter((r) => re.test(r.result)).length;
      return res.json({ legacy: true, rows, domains: [], stats: { changed: count(/^changed$/), wouldChange: count(/^would-change$/), flagged: count(/^flagged$/), failed: count(/FAILED/) } });
    }
    res.status(404).json({ error: 'No report for this job yet (it is written when the job finishes).' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/ret-care-points/:jobId/csv
router.get('/:jobId/csv', (req, res) => {
  const csv = file(req.params.jobId, 'csv');
  if (!csv || !fs.existsSync(csv)) return res.status(404).json({ error: 'No CSV found for this job.' });
  res.download(csv, `ret-care-points-${req.params.jobId.slice(0, 8)}.csv`);
});

const KIND_ORDER = { mismatch: 1, ambiguous: 2, review: 3, 'no-match': 4 };
const KIND_LABEL = { mismatch: 'Applied — differs from sheet baseline', ambiguous: 'Ambiguous match', review: 'Possible match (not applied)', 'no-match': 'No sheet row for this item' };

// GET /api/ret-care-points/:jobId/xlsx — iteration workbook: what to look at, what to decide, what to add
router.get('/:jobId/xlsx', async (req, res) => {
  try {
    const json = file(req.params.jobId, 'json');
    if (!json || !fs.existsSync(json)) return res.status(404).json({ error: 'No report for this job.' });
    const rep = JSON.parse(fs.readFileSync(json, 'utf8'));
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const head = (ws, cols) => { ws.addRow(cols.map((c) => c[0])).font = { bold: true }; cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; }); ws.views = [{ state: 'frozen', ySplit: 1 }]; };
    const rows = rep.rows || [];
    const attn = rows.filter((r) => r.attention).sort((a, b) => (KIND_ORDER[a.attention] || 9) - (KIND_ORDER[b.attention] || 9));

    const sum = wb.addWorksheet('Summary');
    const s = rep.stats || {};
    [[`Care points run — ${rep.toolName || ''}`], [rep.dryRun ? 'DRY RUN (nothing saved)' : 'LIVE (saved to the draft)'], [],
      ['Applied / would apply', (s.changed || 0) + (s.wouldChange || 0)], ['Already at target', s.alreadyAtTarget || 0], ['Needs attention', attn.length],
      ...Object.keys(KIND_LABEL).map((k) => [`   ${KIND_LABEL[k]}`, attn.filter((r) => r.attention === k).length]),
      ['Template rows with no matching answer', (rep.templateUnused || []).length], ['Failed', s.failed || 0], [],
      ['How to use', 'Work the "Needs attention" tab top to bottom: fill the Decision column, then add the alias / row it implies to the template and re-run. Rows are ordered by risk.']].forEach((r) => sum.addRow(r));
    sum.getColumn(1).width = 44; sum.getColumn(2).width = 100; sum.getRow(1).font = { bold: true, size: 13 };

    const na = wb.addWorksheet('Needs attention');
    head(na, [['Why', 30], ['Domain', 16], ['Question', 40], ['Care item (need)', 36], ['Answer', 44], ['Tool value', 11], ['Applied value', 12], ['Sheet row matched', 30], ['Score', 8], ['Suggested action', 70], ['Decision', 24], ['Notes', 30]]);
    attn.forEach((r) => na.addRow([KIND_LABEL[r.attention] || r.attention, r.domain, r.q, r.need, r.answer, r.old, r.result === 'changed' || r.result === 'would-change' ? r.new : '', r.matched, r.score, r.suggest, '', '']));

    const ap = wb.addWorksheet('Applied');
    head(ap, [['Domain', 16], ['Question', 40], ['Care item (need)', 36], ['Answer', 44], ['Was', 9], ['Now', 9], ['Matched sheet row', 32], ['Confidence', 12], ['Result', 14], ['Flag', 14]]);
    rows.filter((r) => r.result === 'changed' || r.result === 'would-change').forEach((r) => ap.addRow([r.domain, r.q, r.need, r.answer, r.old, r.new, r.matched, r.confidence, r.result, r.attention]));

    const un = wb.addWorksheet('Unused template rows');
    head(un, [['Sheet row', 40], ['Target', 10], ['Sheet "was"', 11], ['Suggested action', 90]]);
    (rep.templateUnused || []).forEach((r) => un.addRow([r.label, r.newPoints, r.oldPoints, r.suggest]));

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ret-care-points-iteration-${req.params.jobId.slice(0, 8)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.parseCsv = parseCsv;
module.exports = router;
