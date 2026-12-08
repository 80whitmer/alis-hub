const express = require('express');
const { oauthRouter } = require('../services/mcpClient');
const jira = require('../services/jira');
const db = require('../db/database');

// /oauth/status, /oauth/start, /oauth/callback (callback must match ATLASSIAN_REDIRECT_URI,
// default http://localhost:<PORT>/api/atlassian/oauth/callback), plus Jira read endpoints.
const router = oauthRouter(jira.conn);

router.get('/', (req, res) => res.json(jira.status()));

router.post('/sweep', async (req, res) => {
  try {
    const days = Number(req.body?.lookbackDays);
    await jira.sweep(Number.isFinite(days) && days > 0 && days <= 365 ? { lookbackDays: days } : {});
    res.json(jira.status());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Search the stored issues: ?q=free text&project=CS&open=1&limit=25. Also returns a link to run the same text search in Jira.
router.get('/search', (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const r = db.searchJiraIssues({ q, project: req.query.project || null, openOnly: req.query.open === '1', limit: Number(req.query.limit) || 25 });
    res.json({ ...r, jiraUrl: q ? jira.searchUrl(q) : null });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Stored ODM/Jira requests for one ALIS subdomain ("viva") or HubSpot company id.
router.get('/issues', (req, res) => {
  const host = req.query.host ? String(req.query.host).toLowerCase().replace(/\.alisonline\.com$/, '') : null;
  const companyId = req.query.companyId ? String(req.query.companyId) : null;
  if (!host && !companyId) return res.status(400).json({ error: 'host or companyId is required' });
  if ((host && !/^[a-z0-9-]+$/.test(host)) || (companyId && !/^\d+$/.test(companyId))) return res.status(400).json({ error: 'invalid host or companyId' });
  try { res.json({ issues: db.listJiraIssues({ host, companyId }) }); } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
