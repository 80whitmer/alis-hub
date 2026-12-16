/**
 * rolePermissionsPage.js
 * ALIS Admin "Manage Company Roles" (admin.alisonline.com/Customers/Roles/<companyId>) and the
 * per-role "Edit Role" permission page (/Customers/Roles/<companyId>/Edit/<roleId>).
 *
 * CONFIRMED LIVE (Dec 2026, read-only probe on Leisure Care, company 634):
 *  - Roles list: one <tr> per enabled role; col 0 = role name (e.g. "1 Accounting Team" — the leading
 *    "1 " is part of the real name), Options column has Edit / Clone / Migrate links. Disabled roles are
 *    hidden behind "Show disabled roles" and are not read. No pagination on a 20-row company.
 *  - Edit Role: ~490 permission rows. Each row is
 *      <td><div class="icheckbox_square-green"><input type="checkbox" class="permissionEnable" id="464"
 *          data-prerequisites=""><ins class="iCheck-helper"></ins></div></td>
 *      <td data-name="Name">View AI Summaries</td><td data-name="Description">…</td>
 *    The <input> is opacity 0 (iCheck), so the click has to land on the sibling <ins.iCheck-helper> — that
 *    is also what fires the page's own prerequisite handlers.
 *  - One "Save" submit button posts the form back to /Customers/Roles/<companyId>/Edit/<roleId>.
 */

const ADMIN = 'https://admin.alisonline.com';
const rolesUrl = (companyId) => `${ADMIN}/Customers/Roles/${companyId}`;

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Every enabled, editable role on the company's Manage Company Roles page: [{ name, roleId, editUrl, users }].
 * CONFIRMED LIVE (Dec 2026): the grid paginates at 20 rows via ?grid-page=N (Leisure Care has a page 2 with two
 * more company roles plus a "System" role whose button is "Customize" rather than "Edit" — system roles have no
 * /Edit/ link, so they are not listed and are never touched). Pages are read until one adds no new roles.
 */
async function listRoles(page, companyId) {
  const byHref = new Map();
  for (let n = 1; n <= 25; n++) {
    await page.goto(n === 1 ? rolesUrl(companyId) : `${rolesUrl(companyId)}?grid-page=${n}`, { waitUntil: 'networkidle' });
    const rows = await page.evaluate(() => {
      const out = [];
      for (const tr of document.querySelectorAll('table tbody tr')) {
        const edit = tr.querySelector('a[href*="/Edit/"]');
        if (!edit || !tr.cells[0]) continue;
        out.push({
          name: tr.cells[0].innerText.replace(/\s+/g, ' ').trim(),
          href: edit.getAttribute('href'),
          users: (tr.cells[3]?.innerText || '').trim(),
        });
      }
      return out;
    });
    const before = byHref.size;
    rows.forEach((r) => byHref.set(r.href, r));
    // A page past the last one repeats the final page or comes back empty — either way nothing new.
    const hasMore = await page.evaluate((next) => !!document.querySelector(`.pagination a[href*="grid-page=${next}"], a[href*="grid-page=${next}"]`), n + 1);
    if (byHref.size === before || (!hasMore && n > 1)) break;
    if (!hasMore && n === 1) break;
  }
  if (!byHref.size) {
    throw new Error(`No roles found at ${rolesUrl(companyId)} — wrong company ID, or the page layout changed.`);
  }
  return [...byHref.values()].map((r) => ({
    name: r.name,
    roleId: (r.href.match(/\/Edit\/(\d+)/) || [])[1] || null,
    editUrl: new URL(r.href, ADMIN).href,
    users: r.users,
  }));
}

async function openRoleEdit(page, role) {
  await page.goto(role.editUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('input.permissionEnable', { state: 'attached', timeout: 20_000 });
}

/** Every permission row whose Name cell equals `name` (case/space-insensitive): [{ id, checked, name }]. */
async function findPermission(page, name) {
  const want = norm(name);
  return page.evaluate((w) => {
    const n = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const out = [];
    for (const cb of document.querySelectorAll('input.permissionEnable')) {
      const tr = cb.closest('tr');
      const nameCell = tr && (tr.querySelector('td[data-name="Name"]') || tr.cells[1]);
      if (nameCell && n(nameCell.textContent) === w) {
        out.push({ id: cb.id, checked: cb.checked, name: nameCell.textContent.trim() });
      }
    }
    return out;
  }, want);
}

/** Close matches for a permission name that found nothing — makes a typo obvious in the report. */
async function suggestPermissions(page, name) {
  const w = norm(name).split(' ').filter((x) => x.length > 2);
  return page.evaluate((words) => {
    const n = (s) => String(s || '').toLowerCase();
    const hits = [];
    for (const cb of document.querySelectorAll('input.permissionEnable')) {
      const cell = cb.closest('tr')?.querySelector('td[data-name="Name"]');
      const t = cell?.textContent.trim();
      if (t && words.length && words.every((x) => n(t).includes(x))) hits.push(t);
    }
    return [...new Set(hits)].slice(0, 5);
  }, w);
}

/** Ids of every checked permission checkbox on the page. */
async function checkedIds(page) {
  return page.evaluate(() => [...document.querySelectorAll('input.permissionEnable')].filter((c) => c.checked).map((c) => c.id));
}

/** Name for a permission checkbox id (for describing side effects). */
async function nameOfId(page, id) {
  return page.evaluate((i) => document.getElementById(i)?.closest('tr')?.querySelector('td[data-name="Name"]')?.textContent.trim() || i, id);
}

/**
 * Sets one permission checkbox to `want` (true = ticked). Clicks the iCheck helper so the page's own
 * handlers run, then re-reads the state. Returns 'already' | 'changed'; throws if the click didn't take.
 */
async function setPermissionState(page, id, want) {
  const input = page.locator(`input.permissionEnable[id="${id}"]`);
  if ((await input.isChecked()) === want) return 'already';
  const helper = page.locator(`input.permissionEnable[id="${id}"] ~ ins.iCheck-helper`);
  await helper.scrollIntoViewIfNeeded();
  await helper.click();
  await page.waitForTimeout(150);
  if ((await input.isChecked()) !== want) throw new Error(`Checkbox ${id} did not ${want ? 'tick' : 'untick'} after clicking it.`);
  return 'changed';
}

/**
 * Presses Save and waits for ALIS to finish. CONFIRMED LIVE (Dec 2026): a successful save POSTs the form and
 * ALIS redirects to the roles list, so rely on the POST response, then let the caller verify by re-opening the role.
 */
async function saveRole(page) {
  const save = page.locator('button[type="submit"]:has-text("Save"), input[type="submit"][value="Save"]').first();
  const posted = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/Customers\/Roles\/\d+\/Edit\/\d+/.test(r.url()),
    { timeout: 45_000 },
  );
  await save.click();
  const resp = await posted;
  if (resp.status() >= 400) throw new Error(`ALIS rejected the save (HTTP ${resp.status()}).`);
  // CONFIRMED LIVE: a good save redirects to the roles list (a beat after the POST response). Wait for that;
  // still sitting on /Edit/ after the wait means ALIS bounced the form back.
  const left = await page.waitForURL((u) => !/\/Edit\/\d+/.test(u.pathname), { timeout: 30_000, waitUntil: 'load' }).then(() => true, () => false);
  if (!left) {
    const err = await page.evaluate(() => (document.querySelector('.validation-summary-errors, .alert-danger, .field-validation-error')?.innerText || '').trim()).catch(() => '');
    throw new Error(`ALIS kept the edit page open after saving${err ? `: ${err.slice(0, 200)}` : ''}`);
  }
}

module.exports = {
  rolesUrl, norm, listRoles, openRoleEdit, findPermission, suggestPermissions,
  checkedIds, nameOfId, setPermissionState, saveRole,
};
