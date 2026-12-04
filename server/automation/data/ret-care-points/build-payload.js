/**
 * Builds a ret-care-points payload ("old → new care points" template) from the
 * Leisure Care "HS Service Minutes" workbook's "Proposed Incr" sheet.
 *   node build-payload.js "<path to xlsx>" [out.json]
 * Col A = label, F = current points, G = proposed points. Rows with no/zero points are dropped.
 */
const path = require('path');
const ExcelJS = require('exceljs');

(async () => {
  const [, , xlsx, out = path.join(__dirname, 'ret-care-points-payload.json')] = process.argv;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsx);
  const ws = wb.getWorksheet('Proposed Incr');
  const val = (c) => (c && c.result !== undefined ? c.result : c);
  const rows = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const label = String(r.getCell(1).value || '').trim();
    const o = val(r.getCell(6).value), n = val(r.getCell(7).value);
    if (!label || typeof o !== 'number' || typeof n !== 'number' || o === 0) return;
    rows.push({ label, oldPoints: o, newPoints: n });
  });
  require('fs').writeFileSync(out, JSON.stringify({ toolName: 'Leisure Care Assessment - 12.02.2026 - Updated Points (2)', rows }, null, 2));
  console.log(`${rows.length} rows -> ${out}`);
})();
