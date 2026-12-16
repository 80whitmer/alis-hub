const https = require('https');
const { getOwnerId, getAccountManagerName } = require('./hubspotAccounts');

/**
 * HubSpot Tasks for the Tasks tab — "my" tasks = open tasks associated with
 * any company where I'm the account_manager (Home Offices AND their
 * communities — account_manager is stamped on both), plus open tasks I own
 * that have no company at all. Aaron's rule (Dec 2026): tasks are tactical
 * next steps; tickets still carry project work.
 *
 * Same Bearer-over-raw-https + 429-retry pattern as hubspotAccounts.js,
 * re-implemented here for the same reason that file gives (the codebase
 * duplicates this small helper rather than sharing it).
 */
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function requestOnce(method, path, body) {
  const token = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  if (!token) return Promise.reject(new Error('HUBSPOT_PRIVATE_APP_TOKEN is not set in server/.env'));
  const bodyStr = body ? JSON.stringify(body) : undefined;
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.hubapi.com', path, method, timeout: 30000,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, headers: res.headers, body: raw ? JSON.parse(raw) : {} }); }
        catch { reject(new Error('Non-JSON response from HubSpot')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`HubSpot ${path} timed out after 30s`)));
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// HubSpot's Search API has its own much tighter cap than the 190/10s burst limit: 5 requests
// per second. A refresh fans out ~4 searches per account, so pace every /search call
// through one shared gate (4/s) instead of leaning on 429 retries.
const SEARCH_GAP_MS = 250;
let nextSearchSlot = 0;
async function paceSearch() {
  const now = Date.now();
  const slot = Math.max(now, nextSearchSlot);
  nextSearchSlot = slot + SEARCH_GAP_MS;
  if (slot > now) await sleep(slot - now);
}

const TRANSIENT_NET = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE']);
function isNetworkError(e) { return !!e && (TRANSIENT_NET.has(e.code) || /timed out/i.test(e.message || '')); }

async function hs(method, path, body, attempt = 1) {
  if (path.includes('/search')) await paceSearch();
  let res;
  try {
    res = await requestOnce(method, path, body);
  } catch (e) {
    // DNS blips / dropped connections (laptop sleep, VPN flap): back off and retry before giving up.
    if (isNetworkError(e) && attempt < 5) {
      await sleep(Math.min(8000, 1000 * 2 ** (attempt - 1)) + Math.random() * 500);
      return hs(method, path, body, attempt + 1);
    }
    throw e;
  }
  // HubSpot's burst limit is 190 calls per rolling 10s per app, shared with every other
  // job and page using the token, so a 429 usually clears within ~10s: wait it out
  // (up to ~1 minute) rather than failing the Tasks page.
  if (res.status === 429 && attempt < 8) {
    const ra = Number(res.headers?.['retry-after']);
    await sleep((Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(10000, 1000 * 2 ** (attempt - 1))) + Math.random() * 500);
    return hs(method, path, body, attempt + 1);
  }
  return res;
}

function fail(what, res) {
  const msg = res.body?.message || JSON.stringify(res.body);
  const scopeHint = res.status === 403 ? ' — the private app token may be missing a CRM scope (crm.objects.contacts.write covers task writes; check Settings > Integrations > Private Apps).' : '';
  return new Error(`HubSpot ${what} failed (${res.status}): ${msg}${scopeHint}`);
}

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// HubSpot-defined association type: Task -> Company.
const TASK_TO_COMPANY = 192;
const TASK_PROPERTIES = ['hs_task_subject', 'hs_task_body', 'hs_timestamp', 'hs_task_status', 'hs_task_priority', 'hs_task_type', 'hubspot_owner_id', 'hs_createdate', 'hs_task_completion_date'];
const PRIORITIES = new Set(['NONE', 'LOW', 'MEDIUM', 'HIGH']);

// ── My companies (cached) ────────────────────────────────────────────────
const COMPANY_TTL_MS = 10 * 60 * 1000;
let companyCache = null;

/** Every company where I'm account_manager — Home Offices first, communities too (they take tasks as well). */
async function getMyCompanies({ force = false } = {}) {
  if (!force && companyCache && Date.now() - companyCache.at < COMPANY_TTL_MS) return companyCache.companies;
  const ownerId = await getOwnerId();
  const raw = [];
  let after;
  do {
    const res = await hs('POST', '/crm/v3/objects/companies/search', {
      filterGroups: [{ filters: [{ propertyName: 'account_manager', operator: 'EQ', value: ownerId }] }],
      properties: ['name', 'hs_num_child_companies', 'hs_parent_company_id', 'lifecyclestage'],
      limit: 100,
      ...(after ? { after } : {}),
    });
    if (res.status !== 200) throw fail('company search', res);
    raw.push(...(res.body.results || []));
    after = res.body.paging?.next?.after;
  } while (after);

  const byId = new Map(raw.map((c) => [c.id, c.properties.name]));
  const companies = raw.map((c) => {
    const p = c.properties;
    const parentId = p.hs_parent_company_id || null;
    return {
      id: c.id,
      name: p.name || `(company ${c.id})`,
      isHomeOffice: Number(p.hs_num_child_companies || 0) > 0,
      parentName: parentId ? (byId.get(parentId) || null) : null,
    };
  }).sort((a, b) => (Number(b.isHomeOffice) - Number(a.isHomeOffice)) || a.name.localeCompare(b.name));

  companyCache = { at: Date.now(), companies };
  return companies;
}

// ── Reading tasks ────────────────────────────────────────────────────────
async function searchOpenTasks(filters, statusFilter = { propertyName: 'hs_task_status', operator: 'NEQ', value: 'COMPLETED' }) {
  const out = [];
  let after;
  do {
    const res = await hs('POST', '/crm/v3/objects/tasks/search', {
      filterGroups: [{ filters: [...filters, ...[].concat(statusFilter)] }],
      properties: TASK_PROPERTIES,
      sorts: [{ propertyName: 'hs_timestamp', direction: 'ASCENDING' }],
      limit: 100,
      ...(after ? { after } : {}),
    });
    if (res.status !== 200) throw fail('task search', res);
    out.push(...(res.body.results || []));
    after = res.body.paging?.next?.after;
  } while (after);
  return out;
}

/** task id -> [company ids], via the v4 batch association read (up to 1000 task ids a call). */
async function getTaskCompanyIds(taskIds) {
  const map = new Map();
  for (const ids of chunk(taskIds, 1000)) {
    const res = await hs('POST', '/crm/v4/associations/tasks/companies/batch/read', { inputs: ids.map((id) => ({ id })) });
    if (res.status !== 200 && res.status !== 207) throw fail('task-company association read', res);
    for (const r of res.body.results || []) {
      map.set(String(r.from.id), (r.to || []).map((t) => String(t.toObjectId)));
    }
  }
  return map;
}

async function getCompanyNames(ids) {
  const names = new Map();
  for (const batch of chunk(ids, 100)) {
    const res = await hs('POST', '/crm/v3/objects/companies/batch/read', { properties: ['name'], inputs: batch.map((id) => ({ id })) });
    if (res.status !== 200 && res.status !== 207) throw fail('company name read', res);
    for (const c of res.body.results || []) names.set(c.id, c.properties.name);
  }
  return names;
}

function shapeTask(t, companyIds, companyNames, myOwnerId, portalId) {
  const p = t.properties;
  const ownerId = p.hubspot_owner_id || null;
  return {
    id: t.id,
    subject: p.hs_task_subject || '(no title)',
    body: p.hs_task_body || '',
    dueAt: p.hs_timestamp || null,
    status: p.hs_task_status || 'NOT_STARTED',
    priority: p.hs_task_priority || 'NONE',
    type: p.hs_task_type || 'TODO',
    ownerId,
    ownerName: ownerId ? (ownerId === String(myOwnerId) ? 'Me' : getAccountManagerName(ownerId)) : 'Unassigned',
    companies: companyIds.map((id) => ({ id, name: companyNames.get(id) || `(company ${id})` })),
    url: portalId ? `https://app.hubspot.com/contacts/${portalId}/task/${t.id}` : null,
  };
}

async function listOpenTasks() {
  const ownerId = await getOwnerId();
  const companies = await getMyCompanies();
  const nameById = new Map(companies.map((c) => [c.id, c.name]));

  const byId = new Map();
  for (const batch of chunk(companies.map((c) => c.id), 100)) {
    for (const t of await searchOpenTasks([{ propertyName: 'associations.company', operator: 'IN', values: batch }])) byId.set(t.id, t);
  }
  for (const t of await searchOpenTasks([{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: String(ownerId) }])) byId.set(t.id, t);

  const tasks = [...byId.values()];
  const assoc = await getTaskCompanyIds(tasks.map((t) => t.id));

  const unknown = new Set();
  for (const ids of assoc.values()) for (const id of ids) if (!nameById.has(id)) unknown.add(id);
  const extraNames = unknown.size ? await getCompanyNames([...unknown]) : new Map();
  const names = new Map([...nameById, ...extraNames]);

  const portalId = process.env.HUBSPOT_PORTAL_ID || null;
  const shaped = tasks.map((t) => shapeTask(t, assoc.get(t.id) || [], names, ownerId, portalId));
  shaped.sort((a, b) => (a.dueAt || '9999').localeCompare(b.dueAt || '9999'));
  recordTaskSnapshot({ tasks: shaped });
  return { ownerId: String(ownerId), tasks: shaped };
}

// ── Activity (opened / closed per day) ───────────────────────────────────
// Slim {createdAt, closedAt} list for the Tasks tab's calendar heatmaps: tasks
// created or completed in the last 12 months, plus everything still open, for my accounts or owned by me.
// Cached for 30 minutes (it is a few dozen search calls).
const ACTIVITY_TTL_MS = 30 * 60 * 1000;
let activityCache = null;

async function getTaskActivity({ force = false } = {}) {
  if (!force && activityCache && Date.now() - activityCache.at < ACTIVITY_TTL_MS) return activityCache.items;
  const ownerId = await getOwnerId();
  const companies = await getMyCompanies();
  const since = String(Date.now() - 365 * 86400000);
  const scopes = [
    ...chunk(companies.map((c) => c.id), 100).map((batch) => [{ propertyName: 'associations.company', operator: 'IN', values: batch }]),
    [{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: String(ownerId) }],
  ];
  const created = { propertyName: 'hs_createdate', operator: 'GTE', value: since };
  const closed = [{ propertyName: 'hs_task_status', operator: 'EQ', value: 'COMPLETED' }, { propertyName: 'hs_task_completion_date', operator: 'GTE', value: since }];
  const byId = new Map();
  for (const scope of scopes) {
    // Everything still open (any age) so older open tasks count toward the backlog line.
    for (const extra of [created, closed, undefined]) {
      for (const t of await (extra ? searchOpenTasks(scope, extra) : searchOpenTasks(scope))) {
        const p = t.properties || {};
        byId.set(t.id, {
          createdAt: p.hs_createdate || null,
          closedAt: p.hs_task_status === 'COMPLETED' ? (p.hs_task_completion_date || p.hs_lastmodifieddate || null) : null,
        });
      }
    }
  }
  const items = [...byId.values()];
  activityCache = { at: Date.now(), items };
  return items;
}

// ── Per-account task stats (Account Health / Team AM tables + scoring) ───
// Per Home Office: open, closed (all-time COMPLETED, same basis as the
// tables' Closed Tickets), overdue (open and due before today, same rule as
// the Tasks tab) and the most recent task activity (last-modified date of
// any task, which moves on create, edit and complete). Tasks on the Home
// Office itself AND on its communities (child companies) all count, same
// "tasks live on both" reasoning as the Tasks tab above.
//
// Uses the search endpoint's `total` with limit 1 rather than paging tasks:
// a few cheap calls per account, no 10,000-result search cap to trip over,
// and a task associated with both the Home Office and a community counts
// once (one IN query per account). A family of more than 100 companies is
// split into 100-id chunks and summed, which could count a task twice only
// if it's associated across two chunks — rare enough to accept.
const OPEN_FILTER = { propertyName: 'hs_task_status', operator: 'NEQ', value: 'COMPLETED' };
const CLOSED_FILTER = { propertyName: 'hs_task_status', operator: 'EQ', value: 'COMPLETED' };

async function searchFamily(companyIds, filters, extra = {}) {
  let total = 0;
  const results = [];
  for (const batch of chunk(companyIds, 100)) {
    const res = await hs('POST', '/crm/v3/objects/tasks/search', {
      filterGroups: [{ filters: [{ propertyName: 'associations.company', operator: 'IN', values: batch }, ...filters] }],
      limit: 1,
      ...extra,
    });
    if (res.status !== 200) throw fail('task count', res);
    total += res.body.total || 0;
    results.push(...(res.body.results || []));
  }
  return { total, results };
}

/**
 * Map of home-office company id -> { open, closed, overdue, lastActivityAt }.
 * An account whose lookup fails is left out of the map (callers treat that as
 * "keep what we had") rather than failing the whole refresh.
 */
async function getTaskStatsForAccounts(homeOfficeIds, { concurrency = 3, onProgress } = {}) {
  const ids = [...new Set(homeOfficeIds.map(String))];
  const report = (info) => { try { onProgress?.({ total: ids.length, ...info }); } catch { /* progress is best-effort */ } };
  report({ stage: 'children', done: 0, skipped: 0 });
  const childrenByParent = new Map(ids.map((id) => [id, []]));
  for (const batch of chunk(ids, 100)) {
    let after;
    do {
      const res = await hs('POST', '/crm/v3/objects/companies/search', {
        filterGroups: [{ filters: [{ propertyName: 'hs_parent_company_id', operator: 'IN', values: batch }] }],
        properties: ['hs_parent_company_id'],
        limit: 100,
        ...(after ? { after } : {}),
      });
      if (res.status !== 200) throw fail('child company search', res);
      for (const c of res.body.results || []) {
        const parentId = c.properties?.hs_parent_company_id;
        if (parentId && childrenByParent.has(parentId)) childrenByParent.get(parentId).push(c.id);
      }
      after = res.body.paging?.next?.after;
    } while (after);
  }

  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const overdueFilters = [OPEN_FILTER, { propertyName: 'hs_timestamp', operator: 'LT', value: String(startOfToday.getTime()) }];
  const stats = new Map();
  let next = 0;
  let netFailures = 0;
  let offline = false;
  let finished = 0;
  let skipped = 0;
  let lastError = null;
  async function worker() {
    while (next < ids.length && !offline) {
      const id = ids[next++];
      const family = [id, ...childrenByParent.get(id)];
      try {
        const [open, closed, overdue, latest] = await Promise.all([
          searchFamily(family, [OPEN_FILTER]),
          searchFamily(family, [CLOSED_FILTER]),
          searchFamily(family, overdueFilters),
          searchFamily(family, [], { properties: ['hs_lastmodifieddate'], sorts: [{ propertyName: 'hs_lastmodifieddate', direction: 'DESCENDING' }] }),
        ]);
        const dates = latest.results.map((t) => t.properties?.hs_lastmodifieddate).filter(Boolean).sort();
        stats.set(id, { open: open.total, closed: closed.total, overdue: overdue.total, lastActivityAt: dates.length ? dates[dates.length - 1] : null });
        netFailures = 0;
      } catch (e) {
        skipped += 1;
        lastError = e.message;
        console.warn(`[tasks] task stats skipped for company ${id}: ${e.message}`);
        // Several accounts in a row failing at the network level (after retries) means we're
        // offline, not that these accounts are bad: stop instead of logging 70 more failures.
        if (isNetworkError(e) && ++netFailures >= 3 && !offline) {
          offline = true;
          console.warn('[tasks] HubSpot unreachable (DNS/network); abandoning the rest of this task-stats pass. Existing stats are kept.');
        }
      }
      finished += 1;
      report({ stage: 'accounts', done: finished, skipped, lastError, offline });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return stats;
}

// ── Reporting snapshots ──────────────────────────────────────────────────
// One point per metric per day in kpi_metric_history (scope 'tasks') — same
// "captured whenever the data is loaded" pattern as the Account Health
// dashboard's reportables. Open/overdue come free from the task list we just
// pulled; "closed" needs its own search (tasks completed in the last 7 days
// on my accounts or owned by me), so it's best-effort and never blocks.
const CLOSED_WINDOW_DAYS = 7;

async function countRecentlyClosed() {
  const ownerId = await getOwnerId();
  const companies = await getMyCompanies();
  const since = String(Date.now() - CLOSED_WINDOW_DAYS * 86400000);
  const completed = [
    { propertyName: 'hs_task_status', operator: 'EQ', value: 'COMPLETED' },
    { propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: since },
  ];
  const ids = new Set();
  for (const batch of chunk(companies.map((c) => c.id), 100)) {
    for (const t of await searchOpenTasks([{ propertyName: 'associations.company', operator: 'IN', values: batch }], completed)) ids.add(t.id);
  }
  for (const t of await searchOpenTasks([{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: String(ownerId) }], completed)) ids.add(t.id);
  return ids.size;
}

let lastSnapshotAt = 0;
/** Records today's open / overdue / closed-last-7-days counts. Throttled to once per 10 minutes; never throws. */
async function recordTaskSnapshot({ tasks }) {
  if (Date.now() - lastSnapshotAt < 10 * 60 * 1000) return;
  lastSnapshotAt = Date.now();
  try {
    const { recordKpiMetricSnapshots } = require('../db/database');
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const rows = [
      { scopeKey: 'portfolio', metricKey: 'tasksOpen', value: tasks.length },
      { scopeKey: 'portfolio', metricKey: 'tasksOverdue', value: tasks.filter((t) => t.dueAt && new Date(t.dueAt) < startOfToday).length },
    ];
    try { rows.push({ scopeKey: 'portfolio', metricKey: 'tasksClosedLast7d', value: await countRecentlyClosed() }); }
    catch (e) { console.warn('[tasks] closed-count snapshot skipped:', e.message); }
    recordKpiMetricSnapshots('tasks', rows);
  } catch (e) {
    lastSnapshotAt = 0;
    console.warn('[tasks] snapshot failed:', e.message);
  }
}

/** For the Account Health refresh: pull the open list and record a snapshot. Never throws. */
async function snapshotTasksNow() {
  try { await listOpenTasks(); } catch (e) { console.warn('[tasks] snapshot pull failed:', e.message); }
}

// ── Writing tasks ────────────────────────────────────────────────────────
function cleanInput({ subject, body, dueAt, priority, status }, { partial }) {
  const props = {};
  if (subject !== undefined) {
    const s = String(subject).trim();
    if (!s) throw badRequest('Task title is required');
    props.hs_task_subject = s.slice(0, 500);
  } else if (!partial) {
    throw badRequest('Task title is required');
  }
  if (body !== undefined) props.hs_task_body = String(body);
  if (dueAt !== undefined) {
    const d = new Date(dueAt);
    if (Number.isNaN(d.getTime())) throw badRequest('Invalid due date');
    props.hs_timestamp = d.toISOString();
  }
  if (priority !== undefined) {
    if (!PRIORITIES.has(priority)) throw badRequest('Invalid priority');
    props.hs_task_priority = priority;
  }
  if (status !== undefined) {
    if (!['NOT_STARTED', 'COMPLETED'].includes(status)) throw badRequest('Invalid status');
    props.hs_task_status = status;
  }
  return props;
}

async function createTask({ subject, body, dueAt, priority, companyId }) {
  const ownerId = await getOwnerId();
  const props = cleanInput({ subject, body, dueAt: dueAt || new Date().toISOString(), priority }, { partial: false });
  const payload = {
    properties: { ...props, hs_task_type: 'TODO', hs_task_status: 'NOT_STARTED', hubspot_owner_id: String(ownerId) },
    associations: companyId ? [{
      to: { id: String(companyId) },
      types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: TASK_TO_COMPANY }],
    }] : [],
  };
  const res = await hs('POST', '/crm/v3/objects/tasks', payload);
  if (res.status !== 201 && res.status !== 200) throw fail('task create', res);
  const names = companyId ? await getCompanyNames([String(companyId)]) : new Map();
  return shapeTask(res.body, companyId ? [String(companyId)] : [], names, ownerId, process.env.HUBSPOT_PORTAL_ID || null);
}

async function updateTask(id, fields) {
  const props = cleanInput(fields, { partial: true });
  if (Object.keys(props).length === 0) throw badRequest('Nothing to update');
  const res = await hs('PATCH', `/crm/v3/objects/tasks/${id}`, { properties: props });
  if (res.status !== 200) throw fail('task update', res);
  return { id: res.body.id, properties: res.body.properties };
}

// HubSpot-defined association type: Note -> Company.
const NOTE_TO_COMPANY = 202;
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Creates a note on a company (owned by me). Body is plain text; newlines become <br>. */
async function createNote({ companyId, body }) {
  if (!companyId || !/^\d+$/.test(String(companyId))) throw badRequest('A company is required for a note');
  const raw = String(body || '').trim();
  if (!raw) throw badRequest('Note text is required');
  const text = require('./ai/captureStyle').stampNote(raw);
  const ownerId = await getOwnerId();
  const res = await hs('POST', '/crm/v3/objects/notes', {
    properties: { hs_note_body: escapeHtml(text.slice(0, 5000)).replace(/\n/g, '<br>'), hs_timestamp: new Date().toISOString(), hubspot_owner_id: String(ownerId) },
    associations: [{ to: { id: String(companyId) }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: NOTE_TO_COMPANY }] }],
  });
  if (res.status !== 201 && res.status !== 200) throw fail('note create', res);
  return { id: res.body.id };
}

/** Marks many tasks COMPLETED via HubSpot's batch update (100 a call). Returns { completed: [ids], failed: [ids] }. */
async function completeTasks(ids) {
  const completed = [];
  const failed = [];
  for (const batch of chunk(ids, 100)) {
    const res = await hs('POST', '/crm/v3/objects/tasks/batch/update', {
      inputs: batch.map((id) => ({ id, properties: { hs_task_status: 'COMPLETED' } })),
    });
    if (res.status === 200 || res.status === 207) {
      const done = new Set((res.body.results || []).map((r) => String(r.id)));
      for (const id of batch) (done.has(id) ? completed : failed).push(id);
    } else {
      failed.push(...batch);
    }
  }
  return { completed, failed };
}

module.exports = { getTaskStatsForAccounts, getTaskActivity, getMyCompanies, listOpenTasks, createTask, updateTask, completeTasks, createNote, snapshotTasksNow };
