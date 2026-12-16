const fs = require('fs');
const path = require('path');
const { newPage, ensureLoggedIn } = require('./playwright/browser');
const rp = require('./playwright/rolePermissionsPage');
const { setJobStatus, setItemStatus, syncJobItems, getJob } = require('../db/database');
const { broadcast } = require('../api/broadcaster');

// Outside server/ on purpose: nodemon restarts the server on any write under it, which would kill a running job.
const REPORTS_ROOT = path.join(__dirname, '..', '..', 'tmp', 'role-permission-reports');

const ALL = new Set(['*', 'all', 'all roles']);
const toList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\n;,]/)).map((s) => String(s).trim()).filter(Boolean);
const normAction = (a) => {
  const s = String(a || '').trim().toLowerCase();
  if (['remove', 'off', 'untick', 'uncheck', 'revoke', 'disable'].includes(s)) return 'remove';
  if (['add', 'on', 'tick', 'check', 'grant', 'enable'].includes(s)) return 'add';
  return null;
};

/**
 * Resolve a role label from the payload to one real role: exact (case/space-insensitive) match first, then the
 * same with ALIS's numeric sort prefix ("1 ", "2 ") ignored — only if that is unambiguous.
 */
function matchRole(roles, label) {
  const n = rp.norm(label);
  const exact = roles.filter((r) => rp.norm(r.name) === n);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return { error: `"${label}" matches ${exact.length} roles exactly` };
  const stripped = roles.filter((r) => rp.norm(r.name).replace(/^\d+\s+/, '') === n.replace(/^\d+\s+/, ''));
  if (stripped.length === 1) return stripped[0];
  return { error: stripped.length ? `"${label}" is ambiguous (${stripped.map((r) => r.name).join(' / ')})` : `no role named "${label}"` };
}

/**
 * Pure: turn `changes` rules into one action list per role.
 *   rule = { role: "*" | "Role name", exceptRoles?: "A, B" | ["A","B"], permission, action: add|remove }
 * Returns { plan: Map(roleName -> [{permission, action}]), errors: [] }. Errors = bad rows, roles that don't
 * exist, or two rules that disagree about the same role + permission.
 */
function buildPlan(roles, changes) {
  const errors = [];
  const plan = new Map();
  (changes || []).forEach((c, i) => {
    const row = `changes[${i + 1}]`;
    const permission = String(c?.permission || '').trim();
    const action = normAction(c?.action);
    const target = String(c?.role ?? '').trim();
    if (!permission) return errors.push(`${row}: permission is required.`);
    if (!action) return errors.push(`${row}: action must be "add" or "remove" (got "${c?.action ?? ''}").`);
    if (!target) return errors.push(`${row}: role is required (a role name, or * for every role).`);

    const except = new Set();
    for (const label of toList(c.exceptRoles)) {
      const m = matchRole(roles, label);
      if (m.error) errors.push(`${row}: exceptRoles — ${m.error}.`); else except.add(m.name);
    }
    let targets;
    if (ALL.has(target.toLowerCase())) {
      targets = roles.filter((r) => !except.has(r.name));
    } else {
      const m = matchRole(roles, target);
      if (m.error) return errors.push(`${row}: ${m.error}.`);
      targets = except.has(m.name) ? [] : [m];
    }
    for (const r of targets) {
      const list = plan.get(r.name) || [];
      const prior = list.find((x) => rp.norm(x.permission) === rp.norm(permission));
      if (prior && prior.action !== action) errors.push(`${row}: conflicts with an earlier row — "${permission}" is both added and removed on "${r.name}".`);
      else if (!prior) list.push({ permission, action });
      plan.set(r.name, list);
    }
  });
  return { plan, errors };
}

/**
 * role-permissions: for a company, open each targeted role's Edit page on ALIS Admin and tick / untick named
 * permissions, then Save. Only ever touches the permissions named in `changes`; if the page itself changes any
 * other checkbox as a side effect (a prerequisite cascade) that role is NOT saved and is flagged for review.
 * Already-correct roles are left alone (no Save). Dry run (default) makes the clicks, reports, and never saves.
 *
 * payload: { companyId, companyName?, dryRun, changes: [{ role, exceptRoles?, permission, action }] }
 * Emits SSE: job_start | progress | item_start | item_done | item_fail | job_done | job_error
 */
async function runRolePermissionsJob(jobId, payload) {
  const emit = (event, data) => broadcast(jobId, event, data);
  const { companyId, companyName, changes, dryRun = true } = payload;
  const failJob = (error) => { setJobStatus(jobId, 'failed', error); emit('job_error', { error }); };

  if (!/^\d+$/.test(String(companyId || '').trim())) return failJob('companyId is required — the number at the end of admin.alisonline.com/Customers/Roles/<id>.');
  if (!Array.isArray(changes) || !changes.length) return failJob('At least one change row is required.');

  let page;
  try {
    page = await newPage();
    await ensureLoggedIn(page, rp.rolesUrl(String(companyId).trim()));
  } catch (err) {
    return failJob(`Login failed: ${err.message}`);
  }

  try {
    const roles = await rp.listRoles(page, String(companyId).trim());
    const { plan, errors } = buildPlan(roles, changes);
    if (errors.length) {
      return failJob(`${errors.join(' ')} — Roles on this company: ${roles.map((r) => r.name).join(' | ')}`);
    }
    if (!plan.size) return failJob('No roles are targeted after applying exceptRoles.');

    const targeted = roles.filter((r) => plan.has(r.name));
    syncJobItems(jobId, targeted.map((r) => r.name));
    setJobStatus(jobId, 'running');
    emit('job_start', { jobId, total: targeted.length, company: companyName, dryRun });
    emit('progress', {
      message: `${dryRun ? 'DRY RUN — nothing will be saved. ' : ''}${targeted.length} of ${roles.length} roles targeted; skipping: ${roles.filter((r) => !plan.has(r.name)).map((r) => r.name).join(', ') || '(none)'}.`,
    });

    const outDir = path.join(REPORTS_ROOT, jobId);
    fs.mkdirSync(outDir, { recursive: true });
    const results = [];
    const flush = () => fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ jobId, companyId, companyName, dryRun, results }, null, 2));
    const cancelled = () => { const j = getJob(jobId); return !j || j.status !== 'running'; };

    for (const role of targeted) {
      if (cancelled()) break;
      setItemStatus(jobId, role.name, 'running');
      emit('item_start', { name: role.name });
      const perms = [];
      try {
        await rp.openRoleEdit(page, role);
        const before = new Set(await rp.checkedIds(page));
        const touched = new Set();   // targeted boxes whose state differs from before
        const targetIds = new Map(); // every targeted box id -> desired state
        let problem = null;

        for (const { permission, action } of plan.get(role.name)) {
          const want = action === 'add';
          const found = await rp.findPermission(page, permission);
          if (!found.length) {
            const hint = await rp.suggestPermissions(page, permission);
            perms.push({ permission, action, status: 'not-found', detail: hint.length ? `Did you mean: ${hint.join(' | ')}` : 'no permission with that exact name on this page' });
            problem = problem || `permission "${permission}" not found`;
            continue;
          }
          if (found.length > 1) {
            perms.push({ permission, action, status: 'ambiguous', detail: `${found.length} rows share this name (ids ${found.map((f) => f.id).join(', ')}) — not touched` });
            problem = problem || `permission "${permission}" is ambiguous`;
            continue;
          }
          const id = found[0].id;
          targetIds.set(id, want);
          // Judge by the role's state BEFORE any click: an earlier click can cascade (ALIS ticks prerequisites
          // itself), which must not make a box that really needed changing look "already set".
          const needed = before.has(id) !== want;
          await rp.setPermissionState(page, id, want);
          if (needed) touched.add(id);
          perms.push({ permission, action, status: !needed ? 'already-set' : (dryRun ? 'would-change' : 'changed'), detail: !needed ? (want ? 'already ticked' : 'already unticked') : (want ? 'ticked' : 'unticked') });
        }

        // Anything else that flipped is the page's own doing (prerequisite cascade) — never save blind.
        const after = new Set(await rp.checkedIds(page));
        // Only flips on boxes the user did NOT ask for are suspicious; a cascade onto a requested box is fine as long as it ends where requested.
        const extra = [...new Set([...before, ...after])].filter((id) => before.has(id) !== after.has(id) && !targetIds.has(id));
        const wrongEnd = [...targetIds].filter(([id, want]) => after.has(id) !== want);
        if (extra.length) {
          const names = await Promise.all(extra.slice(0, 8).map((id) => rp.nameOfId(page, id)));
          problem = `changing this also flipped other permissions (${names.join(', ')}${extra.length > 8 ? ', …' : ''}) — not saved, review manually`;
        }

        if (!problem && wrongEnd.length) {
          const names = await Promise.all(wrongEnd.slice(0, 8).map(([id]) => rp.nameOfId(page, id)));
          problem = `ALIS left these permissions in the wrong state after the clicks (${names.join(', ')}) — not saved, review manually`;
        }

        let outcome;
        if (problem) outcome = 'needs-review';
        else if (!touched.size) outcome = 'no-change';
        else if (dryRun) outcome = 'would-change';
        else {
          await rp.saveRole(page);
          // Re-open and confirm the saved state, so "done" means done.
          await rp.openRoleEdit(page, role);
          for (const p of perms.filter((x) => x.status === 'changed')) {
            const f = (await rp.findPermission(page, p.permission))[0];
            if (!f || f.checked !== (p.action === 'add')) { p.status = 'verify-failed'; p.detail = 'saved, but re-opening the role shows a different state'; problem = 'verification failed'; }
          }
          outcome = problem ? 'needs-review' : 'changed';
        }

        const detail = perms.map((p) => `${p.permission}: ${p.status}${p.status === 'not-found' || p.status === 'ambiguous' ? ` (${p.detail})` : ''}`).join('; ') + (problem && outcome === 'needs-review' ? ` — ${problem}` : '');
        results.push({ role: role.name, roleId: role.roleId, users: role.users, outcome, permissions: perms, note: problem || null });
        if (outcome === 'needs-review') {
          setItemStatus(jobId, role.name, 'failed', detail);
          emit('item_fail', { name: role.name, error: detail });
        } else {
          setItemStatus(jobId, role.name, 'success', null, { outcome, detail });
          emit('item_done', { name: role.name, status: outcome, detail });
        }
      } catch (err) {
        await page.screenshot({ path: path.join(outDir, `error_${role.roleId || 'role'}.png`), fullPage: false }).catch(() => {});
        results.push({ role: role.name, roleId: role.roleId, outcome: 'failed', permissions: perms, note: err.message });
        setItemStatus(jobId, role.name, 'failed', err.message);
        emit('item_fail', { name: role.name, error: err.message });
      }
      flush();
    }

    flush();
    const tally = results.reduce((t, r) => { t[r.outcome] = (t[r.outcome] || 0) + 1; return t; }, {});
    const summary = Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ');
    emit('progress', { message: `Done — ${summary || 'nothing processed'}. Report: tmp/role-permission-reports/${jobId}/results.json` });
    if (cancelled()) { emit('job_error', { error: 'Job cancelled.' }); return; }
    setJobStatus(jobId, 'done');
    emit('job_done', { jobId, company: companyName, total: targeted.length, dryRun, ...tally });
  } catch (err) {
    failJob(err.message);
  } finally {
    await page.context().close().catch(() => {});
  }
}

module.exports = { runRolePermissionsJob, buildPlan, matchRole };
