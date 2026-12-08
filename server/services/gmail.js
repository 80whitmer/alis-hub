const { google } = require('googleapis');
const db = require('../db/database');
const { getAuthorizedClient, grantedScopes } = require('./googleAuth');
const { OWN_DOMAINS, domainIndex } = require('./accountSignals');

/**
 * Gmail correspondence tracking. METADATA ONLY and read-only:
 *  - scope is gmail.readonly, and every thread is fetched with format=metadata
 *    plus an explicit header list (From, To, Cc, Date, Subject), so the API never
 *    returns message bodies or attachments;
 *  - nothing here is sent to an AI service. Only counts and ages derived from
 *    these rows reach Gemini (see accountSignals.correspondenceFacts); the
 *    subject is stored locally for display and is never sent anywhere.
 *
 * Which account does a thread belong to? An external participant's email domain
 * (From/To/Cc) that maps to exactly one company in the domain index (HubSpot key
 * contacts + learned domains). A domain shared by several companies is ignored.
 *
 * Direction: a message sent from an ALIS domain is outbound, anything else inbound.
 * "Awaiting my reply" = the last message is inbound; "awaiting their reply" = the
 * last message is mine.
 */
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const LOOKBACK_DAYS = Number(process.env.GMAIL_SWEEP_LOOKBACK_DAYS || 90);
const DOMAINS_PER_QUERY = 8;
const MAX_PAGES = 3;
const CONCURRENCY = 1;
// Gmail enforces a per-user, per-minute quota-unit budget (threads.get costs 10 units). A first
// sweep over many accounts hit it, so calls are paced and rate-limit errors back off and retry.
const PACE_MS = Number(process.env.GMAIL_PACE_MS || 250);
const BACKOFF_MS = (process.env.GMAIL_BACKOFF_MS || '15000,30000,60000,90000').split(',').map(Number);
const HEADERS = ['From', 'To', 'Cc', 'Date', 'Subject'];

let last = { at: null, companies: 0, threads: 0, skipped: 0, error: null };
let running = false;

const enabled = () => String(process.env.GMAIL_SWEEP_ENABLED || 'true').toLowerCase() !== 'false';
const hasScope = () => grantedScopes().includes(GMAIL_SCOPE);

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const domainsOf = (value) => [...String(value || '').matchAll(EMAIL)].map((m) => m[1].toLowerCase());
const header = (msg, name) => (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
const iso = (ms) => new Date(Number(ms)).toISOString();

/** companyId -> domains, only for domains that map to exactly one company. */
function companyDomains() {
  const out = new Map();
  for (const [domain, ids] of domainIndex()) {
    if (ids.size !== 1) continue;
    const id = [...ids][0];
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(domain);
  }
  return out;
}

/**
 * Pure: reduces a Gmail thread (format=metadata) to what we keep for one company.
 * Returns null when no participant uses one of the company's domains.
 */
function summarizeThread(thread, domains) {
  const msgs = (thread.messages || []).filter((m) => m.internalDate).sort((a, b) => Number(a.internalDate) - Number(b.internalDate));
  if (!msgs.length) return null;
  const involved = msgs.some((m) => ['From', 'To', 'Cc'].some((h) => domainsOf(header(m, h)).some((d) => domains.has(d))));
  if (!involved) return null;
  const dir = (m) => (domainsOf(header(m, 'From')).some((d) => OWN_DOMAINS.has(d)) ? 'out' : 'in');
  const inbound = msgs.filter((m) => dir(m) === 'in');
  const outbound = msgs.filter((m) => dir(m) === 'out');
  const lastMsg = msgs[msgs.length - 1];
  return {
    threadId: thread.id,
    subject: header(msgs[0], 'Subject').replace(/^((re|fwd?):\s*)+/i, '').slice(0, 200),
    messageCount: msgs.length,
    firstAt: iso(msgs[0].internalDate),
    lastAt: iso(lastMsg.internalDate),
    lastDirection: dir(lastMsg),
    lastInboundAt: inbound.length ? iso(inbound[inbound.length - 1].internalDate) : null,
    lastOutboundAt: outbound.length ? iso(outbound[outbound.length - 1].internalDate) : null,
    historyId: String(thread.historyId || ''),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class RateLimited extends Error {}

function isRateLimit(e) {
  const status = e.code || e.status || e.response?.status;
  const msg = String(e.message || '');
  return status === 429 || (status === 403 && /rate|quota/i.test(msg)) || /quota exceeded|rateLimitExceeded/i.test(msg);
}

/** Runs one Gmail call, backing off and retrying on rate-limit errors; throws RateLimited when it keeps failing. */
async function gmailCall(fn) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (!isRateLimit(e)) throw e;
      if (attempt >= BACKOFF_MS.length) throw new RateLimited('Gmail quota exceeded; sweep paused and will resume on the next run (threads already fetched are kept).');
      await sleep(BACKOFF_MS[attempt]);
    }
  }
}

async function listThreadIds(gmail, q) {
  const out = [];
  let pageToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await gmailCall(() => gmail.users.threads.list({ userId: 'me', q, maxResults: 100, pageToken }));
    out.push(...(data.threads || []));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return out; // [{ id, historyId, snippet }] — snippet is ignored
}

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

async function sweepCompany(gmail, companyId, domains, result, sinceDays) {
  const list = [...domains];
  const known = db.getEmailThreadHistoryIds(companyId);
  const seen = new Map();
  for (let i = 0; i < list.length; i += DOMAINS_PER_QUERY) {
    const terms = list.slice(i, i + DOMAINS_PER_QUERY).flatMap((d) => [`from:${d}`, `to:${d}`, `cc:${d}`]).join(' OR ');
    for (const t of await listThreadIds(gmail, `newer_than:${sinceDays}d (${terms})`)) seen.set(t.id, t.historyId);
  }
  const todo = [...seen].filter(([id, hist]) => known.get(id) !== String(hist));
  result.skipped += seen.size - todo.length;
  await pool(todo, CONCURRENCY, async ([id]) => {
    const { data } = await gmailCall(() => gmail.users.threads.get({ userId: 'me', id, format: 'metadata', metadataHeaders: HEADERS }));
    await sleep(PACE_MS);
    const summary = summarizeThread(data, domains);
    if (!summary) return;
    db.upsertEmailThread({ ...summary, companyId });
    result.threads++;
  });
  db.markEmailCompanySwept(companyId, list);
}

async function sweep({ lookbackDays = LOOKBACK_DAYS } = {}) {
  if (running) return { ...last, running: true };
  running = true;
  const result = { at: new Date().toISOString(), companies: 0, threads: 0, skipped: 0, error: null };
  try {
    if (!enabled()) throw new Error('Gmail sweep is disabled (GMAIL_SWEEP_ENABLED=false).');
    if (!hasScope()) throw new Error('Gmail access has not been granted yet. Open /api/google/oauth/start once, signed in to your work Google account, to approve read-only Gmail access.');
    const gmail = google.gmail({ version: 'v1', auth: getAuthorizedClient() });
    for (const [companyId, domains] of companyDomains()) {
      try { await sweepCompany(gmail, companyId, domains, result, Math.max(1, Math.round(lookbackDays))); result.companies++; }
      catch (e) {
        if (e instanceof RateLimited) { result.error = e.message; console.warn('[gmail]', e.message); break; } // stop; progress is kept
        result.error = `company ${companyId}: ${e.message}`; console.warn('[gmail]', result.error);
      }
    }
  } catch (e) {
    result.error = e.message;
  } finally {
    last = result;
    running = false;
  }
  return result;
}

const status = () => ({ enabled: enabled(), connected: hasScope(), running, lookbackDays: LOOKBACK_DAYS, last });

/** Background sweep: shortly after startup, then every GMAIL_SWEEP_MINUTES (default 60; 0 disables). Skipped until the scope is granted. */
function startBackgroundSweep() {
  const minutes = Number(process.env.GMAIL_SWEEP_MINUTES ?? 60);
  if (!minutes || minutes < 0) return;
  const tick = () => { if (enabled() && hasScope()) sweep().catch(() => {}); };
  setTimeout(tick, 60 * 1000).unref();
  setInterval(tick, minutes * 60 * 1000).unref();
}

module.exports = { sweep, status, startBackgroundSweep, summarizeThread, hasScope, GMAIL_SCOPE };
