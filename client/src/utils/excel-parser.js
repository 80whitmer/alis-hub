/**
 * excel-parser.js
 * Parse Excel files into JSON structures using exceljs
 */

import ExcelJS from 'exceljs';

export async function parseExcelFile(file) {
  try {
    const buffer = await file.arrayBuffer();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    // Get first sheet
    const worksheet = workbook.worksheets[0];

    if (!worksheet) {
      throw new Error('No worksheets found in Excel file');
    }

    // Convert to JSON with headers from first row
    const json = [];
    const headers = [];
    let isFirstRow = true;

    worksheet.eachRow((row) => {
      if (isFirstRow) {
        // Extract headers from first row
        row.eachCell((cell) => {
          headers.push(cell.value);
        });
        isFirstRow = false;
      } else {
        // Create object for each data row
        const obj = {};
        row.eachCell((cell, colNumber) => {
          obj[headers[colNumber - 1]] = cell.value;
        });
        json.push(obj);
      }
    });

    return json;
  } catch (err) {
    throw new Error(`Failed to parse Excel: ${err.message}`);
  }
}

/** Splits one CSV line into cells, respecting double-quoted fields that contain commas. */
function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/**
 * Parses a .csv/.xlsx/.xls file into an array of row objects keyed by its
 * header row — generic tabular import, not tied to any one job's column
 * shape (see mapRowsToSchemaItems for turning these into a specific job
 * field's item shape).
 *
 * For a multi-sheet workbook, picks the first sheet whose name
 * case-insensitively matches one of `preferredSheetNames`, falling back to
 * the first sheet — lets one uploaded workbook feed several different job
 * fields (e.g. a "Communities" sheet and a "Care Items" sheet), one sheet
 * per field's own Import control.
 */
export async function parseTabularFile(file, { preferredSheetNames = [] } = {}) {
  if (/\.csv$/i.test(file.name)) {
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length === 0) return [];
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cells = parseCsvLine(line);
      const obj = {};
      headers.forEach((h, i) => { obj[h] = (cells[i] ?? '').trim(); });
      return obj;
    });
  }

  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const wanted = preferredSheetNames.filter(Boolean).map((s) => s.toLowerCase());
  const worksheet =
    workbook.worksheets.find((ws) => wanted.includes(ws.name.toLowerCase())) || workbook.worksheets[0];
  if (!worksheet) throw new Error('No worksheets found in file');

  const rows = [];
  const headers = [];
  let isFirstRow = true;
  worksheet.eachRow((row) => {
    if (isFirstRow) {
      row.eachCell((cell) => headers.push(String(cell.value ?? '').trim()));
      isFirstRow = false;
    } else {
      const obj = {};
      row.eachCell((cell, colNumber) => { obj[headers[colNumber - 1]] = cell.value; });
      rows.push(obj);
    }
  });
  return rows;
}

function triggerDownload(workbook, filename) {
  return workbook.xlsx.writeBuffer().then((buffer) => {
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
}

/**
 * Generates and downloads a blank starter .xlsx for an array-of-objects job
 * field — one sheet, headers taken from each sub-property's title (the
 * same titles mapRowsToSchemaItems matches on, so a file built from this
 * template always re-imports cleanly), and one example row filled from the
 * schema's own `examples` where given. Generic — works for any array
 * field's sub-schema, not just Care Items.
 */
export async function downloadArrayFieldTemplate(fieldLabel, itemProperties) {
  const workbook = new ExcelJS.Workbook();
  const sheetName = (fieldLabel || 'Items').replace(/[[\]*?/\\:]/g, '').slice(0, 31) || 'Items';
  const sheet = workbook.addWorksheet(sheetName);
  const propEntries = Object.entries(itemProperties || {});

  sheet.columns = propEntries.map(([key, prop]) => ({
    header: prop.title || key,
    key,
    width: Math.max(18, (prop.title || key).length + 4),
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.addRow(Object.fromEntries(propEntries.map(([key, prop]) => [key, prop.examples?.[0] ?? ''])));

  await triggerDownload(workbook, `${sheetName.replace(/[^a-z0-9]/gi, '-')}-Template.xlsx`);
}

const GL_TEMPLATE_COLUMNS = [
  ['Community Name', 'communityName', 24],
  ['Billing Settings URL', 'billingSettingsUrl', 52],
  ['Payer Types', 'payers', 22],
  ['Billing Item Name', 'name', 34],
  ['GL Old', 'gl_old', 12],
  ['GL New', 'gl_new', 12],
  ['Disc1 Old', 'disc1_old', 12],
  ['Disc1 New', 'disc1_new', 12],
  ['Disc2 Old', 'disc2_old', 12],
  ['Disc2 New', 'disc2_new', 12],
];

/**
 * Downloads the multi-community template for the Sync GL Accounts job: one row per
 * community x billing item (repeat the community name + URL on every row).
 */
export async function downloadGlSyncTemplate() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('GL Sync');
  sheet.columns = GL_TEMPLATE_COLUMNS.map(([header, key, width]) => ({ header, key, width }));
  sheet.getRow(1).font = { bold: true };
  sheet.addRows([
    { communityName: 'Steadman Hill', billingSettingsUrl: 'https://surpass.alisonline.com/Settings/Billing/1069?tab=private', payers: 'Private, Medicaid', name: 'Assisted Living Apartment Rent', gl_old: '40031', gl_new: '400-10', disc1_old: '41100', disc1_new: '440-01', disc2_old: '41200', disc2_new: '440-02' },
    { communityName: 'Steadman Hill', billingSettingsUrl: 'https://surpass.alisonline.com/Settings/Billing/1069?tab=private', payers: '', name: 'Community Fee', gl_old: '40050', gl_new: '400-20' },
    { communityName: 'Second Community', billingSettingsUrl: 'https://surpass.alisonline.com/Settings/Billing/1070?tab=private', payers: '', name: 'Assisted Living Apartment Rent', gl_old: '40031', gl_new: '400-10' },
  ]);

  const help = workbook.addWorksheet('Instructions');
  help.getColumn(1).width = 110;
  [
    'One row per community x billing item. Repeat the Community Name and Billing Settings URL on every row of that community.',
    'Delete the three example rows before uploading.',
    'Payer Types (optional): the payer tab(s) these rows apply to, e.g. "Medicaid" or "Private, Medicaid". Blank = Private. If a community has different items per payer, give each payer its own rows (same community + URL, different Payer Types).',
    'GL Old and GL New are required per item. Disc1/Disc2 Old/New are optional but must be filled in pairs.',
    'The Sync Date is entered on the job form and applies to every community in the file.',
  ].forEach((line) => help.addRow([line]));

  await triggerDownload(workbook, 'Sync-GL-Accounts-Template.xlsx');
}

/**
 * Parses a filled-in Sync GL Accounts template (.xlsx/.csv) into the job's
 * `communities` payload shape, grouping rows by community name + URL.
 */
export async function parseGlSyncFile(file) {
  const rows = await parseTabularFile(file, { preferredSheetNames: ['GL Sync'] });
  if (!rows.length) throw new Error('No data rows found in the file');

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const colFor = (row, key, header) => {
    const wanted = [key, header].map(norm);
    const h = Object.keys(row).find((k) => wanted.includes(norm(k)));
    const v = h === undefined ? '' : row[h];
    // exceljs gives hyperlinks as { text, hyperlink } objects
    const val = v && typeof v === 'object' ? (v.hyperlink || v.text || v.result || '') : v;
    return String(val ?? '').trim();
  };

  const byKey = new Map();
  const errors = [];
  rows.forEach((row, i) => {
    const get = (idx) => colFor(row, GL_TEMPLATE_COLUMNS[idx][1], GL_TEMPLATE_COLUMNS[idx][0]);
    const [communityName, billingSettingsUrl, payers, name, gl_old, gl_new, disc1_old, disc1_new, disc2_old, disc2_new] =
      GL_TEMPLATE_COLUMNS.map((_, idx) => get(idx));
    if (![communityName, billingSettingsUrl, name, gl_old, gl_new].some(Boolean)) return; // blank row
    const rowLabel = `Row ${i + 2}`;
    if (!communityName) return errors.push(`${rowLabel}: missing Community Name`);
    if (!/^https?:\/\//i.test(billingSettingsUrl)) return errors.push(`${rowLabel} (${communityName}): Billing Settings URL must be a full https:// URL`);
    if (!name) return errors.push(`${rowLabel} (${communityName}): missing Billing Item Name`);
    if (!gl_old || !gl_new) return errors.push(`${rowLabel} (${communityName} / ${name}): GL Old and GL New are required`);
    if (!!disc1_old !== !!disc1_new) errors.push(`${rowLabel} (${name}): Disc1 Old/New must be filled in pairs`);
    if (!!disc2_old !== !!disc2_new) errors.push(`${rowLabel} (${name}): Disc2 Old/New must be filled in pairs`);

    // Rows sharing community + URL + payer list form one entry (its items are applied on each of
    // those payer tabs). A community with different items per payer uses one payer per row group.
    const payerList = payers.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);
    const payerKey = payerList.map((p) => p.toLowerCase()).sort().join(',');
    const key = `${communityName.toLowerCase()}|${billingSettingsUrl}|${payerKey}`;
    if (!byKey.has(key)) byKey.set(key, { communityName, billingSettingsUrl, payerSet: payerList, items: [] });
    const c = byKey.get(key);
    const item = { name, gl_old, gl_new };
    if (disc1_old && disc1_new) Object.assign(item, { disc1_old, disc1_new });
    if (disc2_old && disc2_new) Object.assign(item, { disc2_old, disc2_new });
    c.items.push(item);
  });

  if (errors.length) throw new Error(`Template problems:\n${errors.slice(0, 15).join('\n')}${errors.length > 15 ? `\n...and ${errors.length - 15} more` : ''}`);
  if (!byKey.size) throw new Error('No data rows found in the file');

  return [...byKey.values()].map(({ payerSet, ...c }) => (payerSet.length ? { ...c, payers: payerSet } : c));
}

/**
 * Maps parsed row objects onto an array field's own sub-schema shape by
 * matching each column header against a sub-property's key or title,
 * ignoring case/spaces/punctuation (so "Care Item Name", "care_item_name",
 * and "careItemName" all match a `name` property titled "Care Item Name").
 * Generic replacement for a per-template converter like
 * convertExcelToBillingItems below — works for any array-of-objects job
 * field's sub-schema without a bespoke mapping function.
 */
export function mapRowsToSchemaItems(rows, itemProperties) {
  const propEntries = Object.entries(itemProperties || {});
  const normalize = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  return rows
    .map((row) => {
      const item = {};
      for (const [propKey, propSchema] of propEntries) {
        const candidates = [propKey, propSchema.title].filter(Boolean).map(normalize);
        const matchHeader = Object.keys(row).find((h) => candidates.includes(normalize(h)));
        if (matchHeader !== undefined) {
          const raw = row[matchHeader];
          if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
            item[propKey] = String(raw).trim();
          }
        }
      }
      return item;
    })
    .filter((item) => Object.keys(item).length > 0);
}

/**
 * Convert Excel row structure to GL sync items
 * Handles various column naming conventions
 */
export function convertExcelToBillingItems(excelData) {
  if (!Array.isArray(excelData) || excelData.length === 0) {
    throw new Error('No data found in Excel file');
  }

  const items = excelData.map((row, idx) => {
    // Try to find name column (various naming conventions)
    const name =
      row['name'] ||
      row['Name'] ||
      row['Item Name'] ||
      row['item_name'] ||
      row['Billing Item'];

    if (!name) {
      throw new Error(`Row ${idx + 1}: Missing item name column`);
    }

    // Find GL columns (various conventions)
    const gl_old =
      row['GL Old'] ||
      row['gl_old'] ||
      row['Current GL'] ||
      row['current_gl'] ||
      row['GL_Old'];

    const gl_new =
      row['GL New'] ||
      row['gl_new'] ||
      row['New GL'] ||
      row['new_gl'] ||
      row['GL_New'];

    if (!gl_old || !gl_new) {
      throw new Error(
        `Row ${idx + 1} (${name}): Missing GL Old or GL New column`
      );
    }

    const item = {
      name: String(name).trim(),
      gl_old: String(gl_old).trim(),
      gl_new: String(gl_new).trim(),
    };

    // Add optional discount GL accounts
    const disc1_old =
      row['Disc1 Old'] ||
      row['disc1_old'] ||
      row['Discount 1 Old'] ||
      row['disc1_old'];
    const disc1_new =
      row['Disc1 New'] ||
      row['disc1_new'] ||
      row['Discount 1 New'] ||
      row['disc1_new'];

    if (disc1_old && disc1_new) {
      item.disc1_old = String(disc1_old).trim();
      item.disc1_new = String(disc1_new).trim();
    }

    const disc2_old =
      row['Disc2 Old'] ||
      row['disc2_old'] ||
      row['Discount 2 Old'] ||
      row['disc2_old'];
    const disc2_new =
      row['Disc2 New'] ||
      row['disc2_new'] ||
      row['Discount 2 New'] ||
      row['disc2_new'];

    if (disc2_old && disc2_new) {
      item.disc2_old = String(disc2_old).trim();
      item.disc2_new = String(disc2_new).trim();
    }

    return item;
  });

  return items;
}

/**
 * Validate GL account mapping items
 */
export function validateBillingItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Items array cannot be empty');
  }

  const errors = [];

  items.forEach((item, idx) => {
    if (!item.name) errors.push(`Item ${idx + 1}: Missing name`);
    if (!item.gl_old) errors.push(`Item ${idx + 1}: Missing gl_old`);
    if (!item.gl_new) errors.push(`Item ${idx + 1}: Missing gl_new`);

    if (item.disc1_old && !item.disc1_new) {
      errors.push(`Item ${idx + 1}: Has disc1_old but missing disc1_new`);
    }
    if (!item.disc1_old && item.disc1_new) {
      errors.push(`Item ${idx + 1}: Has disc1_new but missing disc1_old`);
    }

    if (item.disc2_old && !item.disc2_new) {
      errors.push(`Item ${idx + 1}: Has disc2_old but missing disc2_new`);
    }
    if (!item.disc2_old && item.disc2_new) {
      errors.push(`Item ${idx + 1}: Has disc2_new but missing disc2_old`);
    }
  });

  if (errors.length > 0) {
    throw new Error(`Validation errors:\n${errors.join('\n')}`);
  }

  return true;
}
