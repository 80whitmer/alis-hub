const db = require('../db/database');
const { createMcpConnection } = require('./mcpClient');

/**
 * Jira via the Atlassian MCP server (https://mcp.atlassian.com/v2/mcp).
 * READ-ONLY: only searchJiraIssuesUsingJql is ever called. The write tools
 * (create/edit/transition issues, comments, Confluence edits) are never used.
 *
 * What the sweep does: pulls recently updated issues from the configured
 * projects (default ODM, the "OB - Data Migration" request queue that Organic
 * Add, RET, data-import and settings requests land in), maps each to a
 * HubSpot company through the issue's "ALIS Company URL" field (the ALIS
 * subdomain -> company_hosts), and stores status facts in jira_issues plus a
 * timeline signal in account_signals.
 *
 * Privacy: only key, title, status, assignee name, request type and dates are
 * kept. Descriptions, comments and attachments are never requested.
 */
const MCP_URL = process.env.ATLASSIAN_MCP_URL || 'https://mcp.atlassian.com/v2/mcp';
const SITE = process.env.ATLASSIAN_SITE || 'medtelligent.atlassian.net';
const PROJECTS = (process.env.JIRA_SWEEP_PROJECTS || 'ODM,CS,PP').split(',').map((p) => p.trim()).filter(Boolean);
// Friendly names for the project chips and board links (unknown keys fall back to the key).
const PROJECT_NAMES = { ODM: 'Onboarding / Data Migration', CS: 'CS Projects', PP: 'Pharmacy Projects', ESC: 'Escalations' };
const LOOKBACK_DAYS = Number(process.env.JIRA_SWEEP_LOOKBACK_DAYS || 45);
// Site-specific custom field ids (read from the live ODM form, Dec 2026).
const FIELD_HOST = 'customfield_14956'; // "ALIS Company URL"
const FIELD_REQUEST = 'customfield_14980'; // "Project Request"
const FIELDS = ['summary', 'status', 'assignee', 'reporter', 'created', 'updated', 'resolutiondate', FIELD_HOST, FIELD_REQUEST];

const conn = createMcpConnection({ label: 'Atlassian', url: MCP_URL, storeName: 'atlassian-oauth.json', redirectPath: '/api/atlassian/oauth/callback', redirectEnv: 'ATLASSIAN_REDIRECT_URI' });

let last = { at: null, scanned: 0, mapped: 0, unmapped: 0, error: null };
let running = false;

/** All issues matching `jql` (every page). Tolerates the pagination shapes the server has returned. */
async function searchIssues(jql, fields = FIELDS) {
  return conn.withClient(async (client) => {
    const out = [];
    let token = null;
    for (let page = 0; page < 20; page++) {
      const r = await conn.callJson(client, 'searchJiraIssuesUsingJql', { cloudId: SITE, jql, fields, maxResults: 100, ...(token ? { nextPageToken: token } : {}) });
      // The server wraps results as { data: { issues: [...], nextPageToken, isLast } }.
      const body = r.data || r;
      const issues = body.issues || {};
      const nodes = Array.isArray(issues) ? issues : (issues.nodes || []);
      out.push(...nodes);
      const info = issues.pageInfo || body.pageInfo || {};
      token = body.nextPageToken || info.endCursor || null;
      const more = body.isLast === false || info.hasNextPage === true;
      if (!more || !token || !nodes.length) break;
    }
    return out;
  });
}

/** Value of a custom field from either the mapped `customFields` object or a raw customfield_ key. */
function customValue(fields, id) {
  const raw = fields?.[id];
  if (raw != null) return typeof raw === 'object' && 'value' in raw ? raw.value : raw;
  for (const f of Object.values(fields?.customFields || {})) if (f?.id === id) return f.value;
  return null;
}

const text = (v) => (v == null ? null : typeof v === 'object' ? (v.value ?? v.name ?? null) : String(v));

/** "viva.alisonline.com", "https://starling.alisonline.com/Settings/X" -> "viva" / "starling". */
function hostFrom(value) {
  const m = /([a-z0-9-]+)\.alisonline\.com/i.exec(String(value || ''));
  return m ? m[1].toLowerCase() : null;
}

/** Jira returns the category as key (new|indeterminate|done) or only its display name (To Do|In Progress|Done). */
function categoryOf(status) {
  const c = status?.statusCategory || {};
  const key = String(c.key || '').toLowerCase();
  if (['new', 'indeterminate', 'done'].includes(key)) return key;
  const name = String(c.name || '').toLowerCase();
  if (!name) return null;
  return name === 'done' || name.includes('complete') ? 'done' : name === 'to do' ? 'new' : 'indeterminate';
}

const day = (d) => (d ? String(d).slice(0, 10) : null);

function normalizeIssue(node) {
  const f = node.fields || {};
  return {
    key: node.key,
    project: String(node.key || '').split('-')[0],
    summary: String(f.summary || '').slice(0, 300),
    status: f.status?.name || null,
    statusCategory: categoryOf(f.status), // new | indeterminate | done
    assignee: f.assignee?.displayName || null,
    reporter: f.reporter?.displayName || null,
    requestType: text(customValue(f, FIELD_REQUEST)),
    host: hostFrom(text(customValue(f, FIELD_HOST))),
    createdAt: day(f.created),
    updatedAt: day(f.updated),
    resolvedAt: day(f.resolutiondate),
    url: node.webUrl || `https://${SITE}/browse/${node.key}`,
  };
}

async function sweep({ lookbackDays = LOOKBACK_DAYS } = {}) {
  if (running) return { ...last, running: true };
  running = true;
  const result = { at: new Date().toISOString(), scanned: 0, mapped: 0, unmapped: 0, error: null };
  try {
    if (!conn.isConnected()) throw new Error('Atlassian is not connected — sign in once from the Connections page.');
    const jql = `project in (${PROJECTS.join(', ')}) AND (updated >= -${Math.max(1, Math.round(lookbackDays))}d OR statusCategory != Done) ORDER BY updated DESC`;
    for (const node of await searchIssues(jql)) {
      const issue = normalizeIssue(node);
      if (!issue.key) continue;
      issue.companyId = issue.host ? db.getCompanyIdForHost(issue.host) : null;
      db.upsertJiraIssue(issue);
      result.scanned++;
      if (!issue.companyId) { result.unmapped++; continue; }
      result.mapped++;
      db.upsertAccountSignal({
        companyId: issue.companyId, source: 'jira', kind: 'jira_issue', occurredAt: issue.updatedAt || issue.createdAt || result.at.slice(0, 10),
        title: `${issue.key}: ${issue.summary}`, url: issue.url, sourceRef: `jira-${issue.key}|${issue.companyId}`,
        detail: { key: issue.key, status: issue.status, statusCategory: issue.statusCategory, requestType: issue.requestType, assignee: issue.assignee, createdAt: issue.createdAt, resolvedAt: issue.resolvedAt },
      });
    }
  } catch (e) {
    result.error = e.message;
    console.warn('[jira] sweep failed:', e.message);
  } finally {
    last = result;
    running = false;
  }
  return result;
}

// ---- "Mine" and "my clients" filters --------------------------------------------------------

let meName = null;
/** My Jira display name: JIRA_ME_NAME overrides, otherwise asked once from Atlassian (atlassianUserInfo, read-only). */
async function myName() {
  const forced = (process.env.JIRA_ME_NAME || '').trim();
  if (forced) return forced;
  if (meName) return meName;
  if (!conn.isConnected()) return null;
  const r = await conn.withClient((client) => conn.callJson(client, 'atlassianUserInfo', {}));
  const b = r?.data || r || {};
  meName = b.name || b.displayName || b.user?.name || b.account?.name || null;
  return meName;
}

const norm = (s) => ` ${String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()} `;
/** "Leisure Care Home Office" -> " leisure care ". Too-short names are dropped so they can't match everything. */
const clientKeys = (name) => {
  const full = norm(String(name || '').replace(/home office/ig, ''));
  // Tickets say "Agemark", HubSpot says "Agemark Senior Living": also try the name without generic trailing words.
  const core = ` ${full.trim().replace(/( (senior|living|communities|community|group|management|health|healthcare|care services|inc|llc|co|company|the))+$/, '')} `;
  return [...new Set([full, core])].filter((k) => k.trim().length >= 5);
};

/** Predicate: is the ticket assigned to or reported by `name`? */
const isMine = (name) => { const me = String(name || '').trim().toLowerCase(); return (i) => !!me && (String(i.assignee || '').toLowerCase() === me || String(i.reporter || '').toLowerCase() === me); };

/**
 * Predicate: does the ticket belong to one of my accounts (`accounts` = [{ id, name }])? True when its
 * ALIS subdomain is mapped to one of them, or the account name appears in the ticket title. Name
 * matching is what makes this useful at all while most tickets have no mapped subdomain.
 */
function isMyClient(accounts) {
  const ids = new Set(accounts.map((a) => String(a.id)));
  const keys = accounts.flatMap((a) => clientKeys(a.name));
  return (i) => (i.companyId && ids.has(String(i.companyId))) || (keys.length > 0 && keys.some((k) => norm(i.summary).includes(k)));
}

/** Links straight into Jira: each project's page, and a text search of the whole site. */
const projectLinks = () => PROJECTS.map((key) => ({ key, name: PROJECT_NAMES[key] || key, url: `https://${SITE}/browse/${key}` }));
const searchUrl = (q) => `https://${SITE}/issues/?jql=${encodeURIComponent(`text ~ "${String(q).replace(/["\\]/g, ' ').trim()}" ORDER BY updated DESC`)}`;

const status = () => ({ connected: conn.isConnected(), site: SITE, projects: PROJECTS, projectLinks: projectLinks(), running, last });

/** Background sweep: shortly after startup, then every JIRA_SWEEP_MINUTES (default 60; 0 disables). Skipped until signed in. */
function startBackgroundSweep() {
  const minutes = Number(process.env.JIRA_SWEEP_MINUTES ?? 60);
  if (!minutes || minutes < 0) return;
  const tick = () => { if (conn.isConnected()) sweep().catch(() => {}); };
  setTimeout(tick, 45 * 1000).unref();
  setInterval(tick, minutes * 60 * 1000).unref();
}

module.exports = { myName, isMine, isMyClient, searchUrl, conn, sweep, status, startBackgroundSweep, normalizeIssue, hostFrom, searchIssues };
