/**
 * retPage.js
 * Playwright automation for ALIS's Resident Evaluation Tool (RET) builder
 * (`https://{host}.alisonline.com/Settings/Evaluations` → a tool's builder page
 * `/Settings/Evaluations/Tools/{id}`).
 *
 * Selectors confirmed from a live dry run (Dec 2026) unless marked UNVERIFIED:
 *  - Domain rail items: `div.mt-ret-domains-item` with `data-binding-property-name`
 *    (the open one also has class `mt-isActive`; its link has `mt-noclick` and cannot be clicked);
 *    link `a.mt-ret-domains-item-name` loads the domain into `#manageDomain` via ajax.
 *  - Question cards: `.mt-accordion[data-testid="question-accordion-{id}"]`, header `.mt-accordion-hdg`
 *    ("{n}. {text}"); body is hidden until expanded. "Expand All" is `#accordionCollapser`
 *    (its span reads "Expand All"/"Collapse All").
 *  - Answer rows: `.mt-vr_container_x5` → left col `.mt-grid-col_15of24` (answer text), right col
 *    `.mt-grid-col_9of24` (Need badge + "N POINTS").  UNVERIFIED: exact right-col markup — the first
 *    row that has points is dumped as `sample_points_row` in the job's diagnostics.
 *  - Edit: `a[data-testid="question-edit-{id}"]` opens a pane (`#paneWrap`).  UNVERIFIED: the Care Pts
 *    boxes inside the pane — the dry run's editor probe saves its HTML + screenshot.
 * Nothing here ever clicks Publish, Discard, or the list-page Edit button (which would spawn a new
 * draft of a published tool).
 */

const fs = require('fs');

/** All the selectors / label patterns in one place. */
const LOC = {
  listToolLink: (page, name) => page.getByRole('link', { name, exact: true }),
  domainItems: 'div.mt-ret-domains-item',
  domainLink: 'a.mt-ret-domains-item-name',
  expandCollapseBtn: '#accordionCollapser',
  questionCard: '.mt-accordion[data-domain-entity]',
  answerRow: '.mt-vr_container_x5',
  editLink: (page, id) => page.locator(`a[data-testid="question-edit-${id}"]`),
  saveQuestion: (page) => page.getByRole('button', { name: /^save question$/i }).filter({ visible: true }).first(),
  editorPane: '#paneWrap',
};

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

async function settle(page, ms = 800) {
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function saveDiagnostics(page, dir, tag) {
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/${tag}.png`, fullPage: true }).catch(() => {});
    fs.writeFileSync(`${dir}/${tag}.html`, await page.content());
  } catch { /* diagnostics are best-effort */ }
}

/** Tool names + whether each row is an unpublished draft / published, read from the list page. */
async function readToolRows(page) {
  // Rows are `div[data-testid="eval-tool-row-{id}"]`; the status badge reads "Published" / "Draft: New".
  return page.$$eval('[data-testid^="eval-tool-row-"]', (rows) => rows.map((row) => {
    const l = row.querySelector('a[href*="/Settings/Evaluations/Tools/"]:not([href*="/Edit/"]):not([href*="/Copy/"])');
    const badge = (row.querySelector('.mt-badge') || {}).textContent || '';
    return {
      id: (row.getAttribute('data-testid') || '').replace(/\D+/g, ''),
      name: l ? (l.textContent || '').replace(/\s+/g, ' ').trim() : '',
      draft: /draft/i.test(badge) || /Not yet published/i.test(row.textContent || ''),
      published: /^\s*published\s*$/i.test(badge),
    };
  }).filter((r) => r.name));
}

/** Handle to the list row (the element holding the buttons) that contains this tool's link. */
async function rowHandleFor(link) {
  return link.evaluateHandle((el) => el.closest('[data-testid^="eval-tool-row-"]'));
}

/**
 * Opens the tool's builder page from the Evaluations list. Only ever edits an UNPUBLISHED draft.
 * With opts.createDraft and a PUBLISHED tool, clicks that row's Edit button (ALIS then creates a new draft
 * version) and opens the new draft — but stops, and says so, if the tool already has a draft open
 * (ALIS allows one draft per tool). Never clicks Publish, Discard or Deactivate.
 * Returns { url, name, created }.
 */
async function openDraftTool(page, host, toolName, opts = {}) {
  const listUrl = `https://${host}.alisonline.com/Settings/Evaluations`;
  await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await settle(page, 1200);

  const link = LOC.listToolLink(page, toolName);
  const n = await link.count();
  if (n === 0) throw new Error(`Evaluation tool "${toolName}" not found on Settings/Evaluations (names must match exactly).`);
  if (n > 1) throw new Error(`More than one tool is named "${toolName}" — rename one so the job can tell them apart.`);

  const rows = await readToolRows(page);
  const me = rows.find((r) => r.name === toolName);

  if (me && me.draft) {
    await link.first().click();
    await page.waitForURL(/\/Settings\/Evaluations\/Tools\//, { timeout: 30000 });
    await settle(page, 1500);
    return { url: page.url(), name: toolName, created: false };
  }

  if (!(me && me.published)) throw new Error(`"${toolName}" is neither a clear draft nor a clear published tool (it may be retired/inactive) — refusing to touch it.`);
  if (!opts.createDraft) {
    throw new Error(`"${toolName}" is already PUBLISHED. This job only edits drafts. Turn on createDraft to let it click Edit on the Evaluations list to create a draft first, or create the draft yourself and pass the draft's name.`);
  }

  // One draft per tool: if any other unpublished row shares this tool's base name, stop and say so.
  const base = toolName.replace(/\s*\(\d+\)\s*$/, '');
  const existing = rows.filter((r) => r.draft && r.name !== toolName && r.name.startsWith(base));
  if (existing.length) {
    throw new Error(`"${toolName}" already has a draft in progress (${existing.map((r) => `"${r.name}"`).join(', ')}). ALIS allows one draft per tool — pass that draft's name instead, or discard it in ALIS first. Not forcing it.`);
  }

  const before = new Set(rows.map((r) => r.name));
  const row = (await rowHandleFor(link.first())).asElement();
  if (!row) throw new Error(`Could not find the list row for "${toolName}".`);
  // The row's Edit button is a POST link to /Settings/Evaluations/Tools/Edit/{id}.
  const editEl = (await row.evaluateHandle((r) => Array.from(r.querySelectorAll('a[href*="/Tools/Edit/"]')).find((b) => (b.textContent || '').trim() === 'Edit' && b.offsetParent !== null) || null)).asElement();
  if (!editEl) throw new Error(`No usable Edit button on the "${toolName}" row (it may be disabled because a draft is already open) — not forcing it.`);
  await editEl.click();
  await settle(page, 1500);

  // If ALIS asks to confirm, accept only a single unambiguous confirm-style button; otherwise stop and show me.
  const dlg = page.locator('[role=dialog], .mt-modal, .modal.in').filter({ visible: true }).first();
  if (await dlg.count()) {
    const btns = dlg.getByRole('button', { name: /^(edit|continue|yes|ok|confirm|create)/i });
    if ((await btns.count()) === 1) { await btns.first().click(); await settle(page, 1500); }
    else throw new Error('ALIS showed a dialog after Edit that I could not safely answer — diagnostics saved; tell me which button to press.');
  }

  // The new draft is either opened directly (builder URL) or appears as a new Draft row on the list.
  if (!/\/Settings\/Evaluations\/Tools\/\d+/.test(page.url())) {
    await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await settle(page, 1200);
    const after = await readToolRows(page);
    const fresh = after.filter((r) => !before.has(r.name) && r.draft);
    if (fresh.length !== 1) {
      throw new Error(`Clicked Edit but could not identify the new draft (${fresh.length} new draft rows: ${fresh.map((r) => r.name).join(', ') || 'none'}). Check ALIS and pass the draft's name.`);
    }
    await LOC.listToolLink(page, fresh[0].name).first().click();
    await page.waitForURL(/\/Settings\/Evaluations\/Tools\//, { timeout: 30000 });
    await settle(page, 1500);
    return { url: page.url(), name: fresh[0].name, created: true };
  }
  await settle(page, 1500);
  const h1 = norm(await page.locator('h1').first().textContent().catch(() => ''));
  return { url: page.url(), name: h1 || toolName, created: true };
}

/** Domain names straight from the rail items' data attributes. */
async function listDomains(page) {
  await page.locator(LOC.domainItems).first().waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});
  const names = await page.$$eval(LOC.domainItems, (els) => els.map((e) => (e.getAttribute('data-binding-property-name') || '').trim()).filter(Boolean));
  if (!names.length) throw new Error('No domains found in the rail (div.mt-ret-domains-item) — send me the builder page HTML so the locator can be fixed.');
  return names;
}

/** Opens a domain (no click if it is already the active one) and expands every question card. */
async function openDomain(page, name) {
  const item = page.locator(`${LOC.domainItems}[data-binding-property-name="${name.replace(/"/g, '\\"')}"]`).first();
  const active = await item.evaluate((e) => e.classList.contains('mt-isActive')).catch(() => false);
  const expected = Number(await item.getAttribute('data-binding-property-question-count').catch(() => null)) || 0;
  if (!active) {
    const prevIds = await page.$$eval(LOC.questionCard, (els) => els.map((e) => e.getAttribute('data-testid')).join('|'));
    await item.locator(LOC.domainLink).first().click();
    // The domain body is swapped in by ajax — wait until it is actually different from what was showing.
    await page.waitForFunction(({ sel, prev }) => Array.from(document.querySelectorAll(sel)).map((e) => e.getAttribute('data-testid')).join('|') !== prev, { sel: LOC.questionCard, prev: prevIds }, { timeout: 20000 }).catch(() => {});
    await settle(page, 1200);
  }
  await page.locator(LOC.questionCard).first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});
  const btn = page.locator(LOC.expandCollapseBtn);
  if (await btn.count()) {
    const label = norm(await btn.first().textContent());
    if (/expand all/i.test(label)) { await btn.first().click(); await settle(page, 800); }
  }
  return { expectedQuestions: expected };
}

/**
 * Reads every question card on the current domain:
 * [{ id, number, text, answers:[{ text, need, points, rightHtml? }] }].
 */
async function scanQuestions(page) {
  return page.evaluate(({ cardSel, rowSel }) => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    return Array.from(document.querySelectorAll(cardSel)).map((card) => {
      const tid = card.getAttribute('data-testid') || '';
      const id = (tid.match(/(\d+)$/) || [])[1] || card.getAttribute('data-domain-entity-id') || '';
      const head = card.querySelector('.mt-accordion-hdg-txt') || card.querySelector('.mt-accordion-hdg');
      const title = clean(head ? head.textContent : '');
      const m = title.match(/^(\d+)\.\s*(.*)$/);
      const answers = Array.from(card.querySelectorAll(rowSel)).map((row) => {
        const left = row.querySelector('[class*="23of24"]') || row.querySelector('[class*="15of24"]');
        const right = row.querySelector('[class*="9of24"]');
        const rightText = clean(right ? right.textContent : '');
        const pm = rightText.match(/(\d+(?:\.\d+)?)\s*points?/i);
        const need = clean(rightText.replace(/(\d+(?:\.\d+)?)\s*points?.*$/i, ''));
        return {
          text: clean(left ? left.textContent : row.textContent).slice(0, 200),
          need,
          points: pm ? Number(pm[1]) : 0,
          rightHtml: pm ? right.outerHTML.slice(0, 1200) : undefined,
        };
      });
      return { id, number: m ? Number(m[1]) : null, text: m ? m[2] : title, answers };
    });
  }, { cardSel: LOC.questionCard, rowSel: LOC.answerRow });
}

/** Opens the question's Edit pane; resolves once Care Pts inputs appear. */
async function openQuestionEditor(page, q) {
  const edit = LOC.editLink(page, q.id);
  await edit.scrollIntoViewIfNeeded().catch(() => {});
  await edit.click();
  await page.getByText(/care pts/i).first().waitFor({ state: 'visible', timeout: 15000 });
  await settle(page, 500);
}

/**
 * Reads the editor's answer rows: [{ answerText, input (locator), value }].
 * UNVERIFIED selectors — each answer should have a "Care Pts" box; the answer text is the nearest text input.
 */
async function readEditorRows(page) {
  const pane = page.locator(LOC.editorPane);
  const byAttr = page.locator('input[name$=".CarePoints"]').filter({ visible: true });
  const byLabel = page.getByLabel(/care pts/i).filter({ visible: true });
  const set = (await byAttr.count()) ? byAttr : byLabel;
  const n = await set.count();
  const rows = [];
  for (let i = 0; i < n; i++) {
    const input = set.nth(i);
    const answerText = await input.evaluate((el) => {
      let row = el.parentElement;
      for (let k = 0; k < 6 && row; k++) {
        const t = Array.from(row.querySelectorAll('input[type=text],textarea')).find((x) => x !== el && x.value && !/pts|points/i.test(x.name || ''));
        if (t) return t.value;
        row = row.parentElement;
      }
      return '';
    });
    const value = await input.inputValue();
    rows.push({ answerText: norm(answerText), input, value: value === '' ? 0 : Number(value) });
  }
  return rows;
}

async function setPoints(input, value) {
  await input.fill(String(value));
  await input.blur().catch(() => {});
  if (Number(await input.inputValue()) !== Number(value)) throw new Error(`Care Pts box did not take ${value}`);
}

module.exports = {
  LOC, saveDiagnostics, settle, openDraftTool, listDomains, openDomain,
  scanQuestions, openQuestionEditor, readEditorRows, setPoints,
};
