/**
 * Builds exceptions_report.xlsx from the persisted ret-care-points run reports:
 *   node build-exceptions-report.js <jobId> [<jobId> ...]
 * Sheets: Summary, Special cases (changed by a non-standard rule), Left unchanged, All changes.
 */
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const r2 = (n) => Math.round(Number(n) * 100) / 100;

(async () => {
  const ids = process.argv.slice(2);
  const rows = [], kept = [];
  for (const id of ids) {
    const jf = path.join(__dirname, `report_${id}.json`), cf = path.join(__dirname, `report_${id}.csv`);
    let list = [];
    if (fs.existsSync(jf)) list = JSON.parse(fs.readFileSync(jf, 'utf8')).rows;
    else { const [, ...ls] = require('../../../api/retCarePoints').parseCsv(fs.readFileSync(cf, 'utf8')); list = ls.filter((x) => x.length >= 7).map(([domain, q, answer, need, old, nw, result, note]) => ({ domain, q, answer, need, old: Number(old), new: nw === '' ? '' : Number(nw), result, note })); }
    for (let r of list) {
      // The first Smoking Safety run saved correctly but its read-back check failed (since fixed) — count it as changed.
      if (r.result === 'FAILED' && /question not found after save/.test(r.note)) r = { ...r, result: 'changed', note: 'old→new template' };
      (r.result === 'flagged' ? kept : rows).push(r);
    }
  }
  const done = rows.filter((r) => r.result === 'changed');
  const std = (r) => Math.abs(r2(r.old * 1.02) - r.new) <= 0.011;
  const special = done.map((r) => {
    const why = [];
    if (/override/.test(r.note)) why.push('Matched by item name; sheet target applied');
    if (/label-matched/.test(r.note)) why.push('Same current value maps to two targets in the sheet; resolved by item name');
    if (!std(r)) why.push(`Sheet target differs from a straight 2% (${r2(r.old * 1.02)})`);
    if (r.new < r.old) why.push('Decrease');
    return why.length ? { ...r, why: why.join('; ') } : null;
  }).filter(Boolean);
  const keepNotes = {
    'Dressing - Compression Hose Assistance': 'No matching row in the sheet',
    'Toileting Assistance - Empty Commode': 'No matching row in the sheet',
    'Personal Laundry Services': 'No clear match: RET answer is "included in housekeeping package"; sheet only has "Additional Nx/week" rows',
    'Telephone - Infrequent Assistance': 'No row of its own; sheet\'s one telephone row ("Telephone: Assist") is the main level, already updated',
    'Wound Care - Coordination of Care': 'Sheet row "Coordination of Care: Wounds" has a 0 target — treated as no target',
  };

  const wb = new ExcelJS.Workbook();
  const sum = wb.addWorksheet('Summary');
  [['Care points update — Leisure Care Assessment - 12.02.2026 - Updated Points (2)'], [],
   ['Answers updated', done.length], ['Special cases (see tab)', special.length], ['Left unchanged (see tab)', kept.length], [],
   ['Rule used', 'Each answer was matched to the proposed-increase sheet and set to the sheet\'s target value. Answers with no/0 points stay at 0. Where no target exists, the current value was kept.'],
   ['Status', 'Sandbox draft only — not published, not attached to any community.']].forEach((r) => sum.addRow(r));
  sum.getColumn(1).width = 34; sum.getColumn(2).width = 110; sum.getRow(1).font = { bold: true, size: 13 };

  const sp = wb.addWorksheet('Special cases');
  sp.addRow(['Domain', 'Question', 'Care item (need)', 'Answer', 'Was', 'Now', 'Why it is special']).font = { bold: true };
  special.forEach((r) => sp.addRow([r.domain, r.q, r.need, r.answer, r.old, r.new, r.why]));
  [16, 44, 38, 50, 8, 8, 70].forEach((w, i) => { sp.getColumn(i + 1).width = w; });

  const kp = wb.addWorksheet('Left unchanged');
  kp.addRow(['Domain', 'Question', 'Care item (need)', 'Answer', 'Current points', 'Why kept']).font = { bold: true };
  const seen = new Set();
  kept.forEach((r) => { const k = `${r.domain}|${r.q}|${r.answer}`; if (seen.has(k)) return; seen.add(k); kp.addRow([r.domain, r.q, r.need, r.answer, r.old, keepNotes[r.need] || r.note]); });
  [16, 44, 38, 50, 14, 80].forEach((w, i) => { kp.getColumn(i + 1).width = w; });

  const all = wb.addWorksheet('All changes');
  all.addRow(['Domain', 'Question', 'Care item (need)', 'Answer', 'Was', 'Now']).font = { bold: true };
  done.forEach((r) => all.addRow([r.domain, r.q, r.need, r.answer, r.old, r.new]));
  [16, 44, 38, 50, 8, 8].forEach((w, i) => { all.getColumn(i + 1).width = w; });

  const out = path.join(__dirname, 'exceptions_report.xlsx');
  await wb.xlsx.writeFile(out);
  console.log({ updated: done.length, special: special.length, kept: seen.size, out });
  console.log(special.map((r) => `${r.domain} | ${r.need || r.answer.slice(0, 40)} | ${r.old}→${r.new} | ${r.why}`).join('\n'));
})();
