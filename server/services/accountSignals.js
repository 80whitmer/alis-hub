const db = require('../db/database');
const { getMyCompanies } = require('./hubspotTasks');

/**
 * Account signals: the single place where "what has happened lately" about an
 * account is kept, for the Account Drawer timeline AND for the AI layer.
 * Only already-redacted text is stored (Gemini's own summary of a meeting,
 * written under a no-resident-names instruction; never raw transcripts).
 *
 * Which account does a meeting belong to? Two independent clues, either is
 * enough:
 *   1. Attendee email domains -> companies, via HubSpot key contacts that
 *      are already cached (key_contacts) plus domains learned from earlier
 *      confident name matches (company_domains). A domain that maps to more
 *      than one company (home office + communities) is ambiguous and ignored.
 *   2. Company names Gemini attached to tasks/notes/blockers (the analyzer
 *      only ever returns names from my own company list).
 */
const OWN_DOMAINS = new Set((process.env.INTERNAL_EMAIL_DOMAINS || 'go-alis.com').toLowerCase().split(',').map((d) => d.trim()).filter(Boolean));
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'aol.com', 'msn.com', 'me.com', 'proton.me', 'protonmail.com']);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const RECENT_BLOCKER_DAYS = 60;
const FACT_WINDOW_DAYS = 120;
const dayMs = 86400000;

/** Lower-cased external (non-ALIS, non-free-mail) domains found in a string or JSON-able object. */
function externalDomains(input) {
  const text = typeof input === 'string' ? input : JSON.stringify(input || '');
  const out = new Set();
  for (const m of text.matchAll(EMAIL_RE)) {
    const d = m[1].toLowerCase().replace(/\.$/, '');
    if (!OWN_DOMAINS.has(d) && !FREE_MAIL.has(d)) out.add(d);
  }
  return [...out];
}

function domainIndex() {
  const idx = new Map(); // domain -> Set(companyId)
  const add = (d, id) => { if (!idx.has(d)) idx.set(d, new Set()); idx.get(d).add(String(id)); };
  for (const r of db.listKeyContactEmails()) for (const d of externalDomains(r.email)) add(d, r.hubspot_company_id);
  for (const r of db.listCompanyDomains()) add(r.domain, r.hubspot_company_id);
  return idx;
}

/**
 * Companies a meeting concerns. `analysis` is the meetingAi result (names are
 * exact entries from `companies`); `attendeeText` is anything containing
 * attendee emails. Returns { ids: string[], via: { [id]: 'attendee'|'name' } }.
 */
function resolveCompanies({ analysis, attendeeText, companies }) {
  const via = {};
  const doms = externalDomains(attendeeText);
  const idx = domainIndex();
  for (const d of doms) {
    const ids = idx.get(d);
    if (ids && ids.size === 1) via[[...ids][0]] = 'attendee';
  }
  const idByName = new Map(companies.map((c) => [c.name.toLowerCase(), String(c.id)]));
  const named = new Set();
  for (const list of [analysis?.tasks, analysis?.waitingOn, analysis?.blockers, analysis?.notes]) {
    for (const row of list || []) if (row.company && idByName.has(String(row.company).toLowerCase())) named.add(idByName.get(String(row.company).toLowerCase()));
  }
  for (const id of named) if (!via[id]) via[id] = 'name';
  // Learn a domain only from the clearest case: one external domain, one named company.
  if (doms.length === 1 && named.size === 1) {
    const only = [...named][0];
    if (!idx.get(doms[0])) db.addCompanyDomain(doms[0], only, 'name-match');
  }
  return { ids: Object.keys(via), via };
}

const clip = (s, n) => String(s || '').slice(0, n);
const cleanTitle = (t) => clip(String(t || '').replace(/\s*-\s*Notes by Gemini\s*$/i, ''), 200);

/** Writes one 'meeting' signal per company the meeting concerns. Returns the number of signals written. */
async function recordMeetingSignals({ fileId, title, meetingDate, url, analysis, attendeeText = '', source }) {
  if (!analysis || !(analysis.summary || '').trim()) return 0;
  const companies = await getMyCompanies();
  const { ids, via } = resolveCompanies({ analysis, attendeeText, companies });
  if (!ids.length) return 0;
  const nameById = new Map(companies.map((c) => [String(c.id), c.name]));
  const forCompany = (rows, id) => (rows || []).filter((r) => (r.company ? String(r.company).toLowerCase() === String(nameById.get(id) || '').toLowerCase() : ids.length === 1));
  for (const id of ids) {
    db.upsertAccountSignal({
      companyId: id, source, kind: 'meeting', occurredAt: meetingDate, title: cleanTitle(title), url,
      sourceRef: `${fileId}|${id}`,
      detail: {
        summary: clip(analysis.summary, 600),
        blockers: forCompany(analysis.blockers, id).map((b) => clip(b.text, 240)).slice(0, 5),
        waitingOn: forCompany(analysis.waitingOn, id).map((w) => ({ who: clip(w.who, 80), what: clip(w.what, 200) })).slice(0, 5),
        commitments: forCompany(analysis.tasks, id).length,
        matchedVia: via[id],
      },
    });
  }
  return ids.length;
}

/** One-time-ish catch-up: turn analyses already stored in meeting_sweeps into signals (name matching only; idempotent). */
async function backfillFromSweeps() {
  let n = 0;
  for (const m of db.listAnalyzedMeetingSweeps()) {
    try {
      n += await recordMeetingSignals({ fileId: m.fileId, title: m.title, meetingDate: m.meetingDate, url: m.url, analysis: m.analysis, source: m.fileId.startsWith('readai-') ? 'readai' : 'drive' });
    } catch (e) { console.warn('[accountSignals] backfill skipped one meeting:', e.message); break; }
  }
  return n;
}

function timeline(companyId, limit = 50) {
  return db.listAccountSignals(companyId, { limit });
}

const daysSince = (d) => (d ? Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / dayMs)) : null);

/** Open engineering/onboarding requests (Jira) for the AI layer: key, title, status, ages only. No descriptions or comments. */
function jiraFacts(companyId) {
  const issues = db.listJiraIssues({ companyId, limit: 100 });
  if (!issues.length) return null;
  const open = issues.filter((i) => i.statusCategory !== 'done');
  const doneRecently = issues.filter((i) => i.statusCategory === 'done' && daysSince(i.resolvedAt || i.updatedAt) <= 30).length;
  return {
    openCount: open.length,
    completedLast30d: doneRecently,
    open: open.slice(0, 10).map((i) => ({ key: i.key, title: i.summary.slice(0, 160), type: i.requestType, status: i.status, unassigned: !i.assignee, daysOpen: daysSince(i.createdAt), daysSinceUpdate: daysSince(i.updatedAt) })),
  };
}

const AWAITING_MY_REPLY_MIN_DAYS = 2;
const AWAITING_THEIR_REPLY_MIN_DAYS = 7;
const STALE_THREAD_DAYS = 45; // an unanswered thread older than this is treated as closed, not waiting

/**
 * Email correspondence stats for one account from stored Gmail metadata, or null
 * when the account has not been swept (unknown is not the same as silent).
 * Numbers only: no subjects, addresses or text ever leave through here.
 */
function correspondenceStats(companyId) {
  if (!companyId || !db.getEmailCompanySwept(companyId)) return null;
  const threads = db.listEmailThreads({ companyId, limit: 500 });
  const latest = (field) => threads.map((t) => t[field]).filter(Boolean).sort().pop() || null;
  const lastIn = latest('lastInboundAt');
  const lastOut = latest('lastOutboundAt');
  const closed = db.getClosedEmailMap();
  const open = (t, dir, min) => !db.isEmailClosed(t, closed) && t.lastDirection === dir && daysSince(t.lastAt) >= min && daysSince(t.lastAt) <= STALE_THREAD_DAYS;
  return {
    threadsLast90d: threads.filter((t) => daysSince(t.lastAt) <= 90).length,
    lastClientEmailDaysAgo: daysSince(lastIn),
    lastEmailFromMeDaysAgo: daysSince(lastOut),
    awaitingMyReply: threads.filter((t) => open(t, 'in', AWAITING_MY_REPLY_MIN_DAYS)).length,
    awaitingTheirReply: threads.filter((t) => open(t, 'out', AWAITING_THEIR_REPLY_MIN_DAYS)).length,
  };
}

/**
 * Allow-listed facts for the AI layer, or null when nothing is known. Meeting
 * summaries are Gemini's own redacted summaries, never transcripts.
 */
function getSignalFacts(companyId) {
  if (!companyId) return null;
  const since = new Date(Date.now() - FACT_WINDOW_DAYS * dayMs).toISOString().slice(0, 10);
  const meetings = db.listAccountSignals(companyId, { sinceIso: since, limit: 20 }).filter((s) => s.kind === 'meeting');
  const engineeringRequests = jiraFacts(companyId);
  const correspondence = correspondenceStats(companyId);
  if (!meetings.length && !engineeringRequests && !correspondence) return null;
  const out = {};
  if (meetings.length) {
    const blockerCutoff = Date.now() - RECENT_BLOCKER_DAYS * dayMs;
    const recentBlockers = meetings.filter((m) => new Date(m.occurredAt).getTime() >= blockerCutoff).flatMap((m) => m.detail?.blockers || []);
    Object.assign(out, {
      lastMeetingDaysAgo: daysSince(meetings[0].occurredAt),
      meetingsLast90d: meetings.filter((m) => daysSince(m.occurredAt) <= 90).length,
      blockersRaisedLast60d: recentBlockers.slice(0, 8),
      recentMeetings: meetings.slice(0, 4).map((m) => ({ date: m.occurredAt, summary: m.detail?.summary || '', waitingOn: (m.detail?.waitingOn || []).map((w) => `${w.who}: ${w.what}`).slice(0, 3) })),
    });
  }
  if (engineeringRequests) out.engineeringRequests = engineeringRequests;
  if (correspondence) out.correspondence = correspondence;
  return out;
}

/** Compact numbers only, for the portfolio-wide scoring prompt. */
function getSignalCounts(companyId) {
  const f = getSignalFacts(companyId);
  if (!f) return null;
  const eng = f.engineeringRequests;
  const mail = f.correspondence;
  return {
    ...(f.lastMeetingDaysAgo != null ? { lastMeetingDaysAgo: f.lastMeetingDaysAgo, meetingsLast90d: f.meetingsLast90d, blockersRaisedLast60d: f.blockersRaisedLast60d.length } : {}),
    ...(eng ? { openEngineeringRequests: eng.openCount, oldestOpenRequestDays: eng.open.reduce((m, i) => Math.max(m, i.daysOpen || 0), 0), unassignedOpenRequests: eng.open.filter((i) => i.unassigned).length } : {}),
    ...(mail ? { emailThreadsLast90d: mail.threadsLast90d, lastClientEmailDaysAgo: mail.lastClientEmailDaysAgo, emailsAwaitingMyReply: mail.awaitingMyReply } : {}),
  };
}

module.exports = { correspondenceStats, OWN_DOMAINS, domainIndex, externalDomains, resolveCompanies, recordMeetingSignals, backfillFromSweeps, timeline, getSignalFacts, getSignalCounts };
