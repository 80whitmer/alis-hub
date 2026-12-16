const express = require('express');
const router = express.Router();
const gmail = require('../services/gmail');
const db = require('../db/database');
const { correspondenceStats } = require('../services/accountSignals');
const { getMyCompanies } = require('../services/hubspotTasks');
const { suggestEmailActions } = require('../services/ai/emailTriageAi');

// Gmail correspondence (metadata only; see services/gmail.js). Nothing here returns message bodies.
const threadUrl = (id) => `https://mail.google.com/mail/u/0/#all/${id}`;
const daysSince = (d) => Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 86400000));

router.get('/', (req, res) => res.json(gmail.status()));

router.post('/sweep', async (req, res) => {
  try {
    const days = Number(req.body?.lookbackDays);
    await gmail.sweep(Number.isFinite(days) && days > 0 && days <= 365 ? { lookbackDays: days } : {});
    res.json(gmail.status());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Stats plus the most recent threads for one HubSpot company id.
router.get('/company/:companyId', (req, res) => {
  if (!/^\d+$/.test(req.params.companyId)) return res.status(400).json({ error: 'invalid company id' });
  try {
    const stats = correspondenceStats(req.params.companyId);
    const threads = stats ? db.listEmailThreads({ companyId: req.params.companyId, limit: 5 }).map((t) => ({ ...t, url: threadUrl(t.threadId) })) : [];
    res.json({ stats, threads });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

/** Threads where the client wrote last and I have not replied (2 to 45 days old), oldest wait first, minus ones I closed (until a newer message arrives). */
async function waitingThreads() {
  const names = new Map((await getMyCompanies()).map((c) => [String(c.id), c.name]));
  const closed = db.getClosedEmailMap();
  const rows = db.listEmailThreads({ sinceIso: new Date(Date.now() - 45 * 86400000).toISOString(), limit: 2000 })
    .filter((t) => t.lastDirection === 'in' && daysSince(t.lastAt) >= 2 && names.has(t.companyId) && !db.isEmailClosed(t, closed))
    .map((t) => ({ threadId: t.threadId, companyId: t.companyId, companyName: names.get(t.companyId), subject: t.subject, lastAt: t.lastAt, daysWaiting: daysSince(t.lastAt), url: threadUrl(t.threadId) }))
    .sort((a, b) => b.daysWaiting - a.daysWaiting);
  return { rows, names };
}

router.get('/waiting', async (req, res) => {
  try { res.json({ threads: (await waitingThreads()).rows }); } catch (err) { res.status(500).json({ error: err.message }); }
});

const validKeys = (list) => Array.isArray(list) && list.length > 0 && list.length <= 500
  && list.every((k) => k && /^[\w-]+$/.test(String(k.threadId)) && /^\d+$/.test(String(k.companyId)));

// Close threads from the waiting list. Local to the hub: Gmail is never changed. A closed thread comes
// back on its own if a newer message arrives. Subject/company are looked up server-side, not trusted from the client.
router.post('/close', async (req, res) => {
  try {
    const list = req.body?.threads;
    if (!validKeys(list)) return res.status(400).json({ error: 'threads: 1-500 of {threadId, companyId} required' });
    const names = new Map((await getMyCompanies()).map((c) => [String(c.id), c.name]));
    const rows = [];
    for (const k of list) {
      const t = db.getEmailThread(k.threadId, k.companyId);
      if (!t) continue;
      rows.push({ threadId: t.threadId, companyId: t.companyId, action: 'closed', subject: t.subject, companyName: names.get(t.companyId) || null, daysWaiting: daysSince(t.lastAt), threadLastAt: t.lastAt });
    }
    db.recordEmailTriage(rows);
    res.json({ closed: rows.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/reopen', (req, res) => {
  try {
    const list = req.body?.threads;
    if (!validKeys(list)) return res.status(400).json({ error: 'threads: 1-500 of {threadId, companyId} required' });
    db.reopenEmailThreads(list);
    res.json({ reopened: list.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// A follow-up task was made for this thread: remember it (the thread stays listed). Gemini learns from it as a "reply needed" example.
router.post('/task-created', async (req, res) => {
  try {
    const k = req.body || {};
    if (!validKeys([k])) return res.status(400).json({ error: 'threadId and companyId required' });
    const t = db.getEmailThread(k.threadId, k.companyId);
    if (!t) return res.json({ recorded: 0 });
    const names = new Map((await getMyCompanies()).map((c) => [String(c.id), c.name]));
    db.recordEmailTriage([{ threadId: t.threadId, companyId: t.companyId, action: 'task', subject: t.subject, companyName: names.get(t.companyId) || null, daysWaiting: daysSince(t.lastAt), threadLastAt: t.lastAt }]);
    res.json({ recorded: 1 });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Ask Gemini which waiting threads can just be closed. Suggestions only; the client preselects them and the user clicks Close.
router.post('/suggest-closes', async (req, res) => {
  try {
    const { rows } = await waitingThreads();
    const out = await suggestEmailActions(rows, db.listEmailTriage({ limit: 200 }));
    res.json(out);
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

module.exports = router;
