const express = require('express');
const router = express.Router();
const gmail = require('../services/gmail');
const db = require('../db/database');
const { correspondenceStats } = require('../services/accountSignals');
const { getMyCompanies } = require('../services/hubspotTasks');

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

// Threads where the client wrote last and I have not replied (2 to 45 days old), oldest wait first.
router.get('/waiting', async (req, res) => {
  try {
    const names = new Map((await getMyCompanies()).map((c) => [String(c.id), c.name]));
    const rows = db.listEmailThreads({ sinceIso: new Date(Date.now() - 45 * 86400000).toISOString(), limit: 2000 })
      .filter((t) => t.lastDirection === 'in' && daysSince(t.lastAt) >= 2 && names.has(t.companyId))
      .map((t) => ({ threadId: t.threadId, companyId: t.companyId, companyName: names.get(t.companyId), subject: t.subject, lastAt: t.lastAt, daysWaiting: daysSince(t.lastAt), url: threadUrl(t.threadId) }))
      .sort((a, b) => b.daysWaiting - a.daysWaiting);
    res.json({ threads: rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
