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
// &scope=mine (assignee or reporter is me) or &scope=clients (tickets for my HubSpot accounts, matched by subdomain or name in the title).
router.get('/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const scope = req.query.scope === 'mine' || req.query.scope === 'clients' ? req.query.scope : null;
    let filter = null; let note = null;
    if (scope === 'mine') {
      const me = await jira.myName().catch(() => null);
      if (me) filter = jira.isMine(me); else note = 'Could not work out your Jira name — set JIRA_ME_NAME in server/.env, or sign in to Atlassian from this page.';
    } else if (scope === 'clients') {
      const accounts = db.listAccountHealthSnapshots().map((a) => ({ id: a.hubspot_company_id, name: a.company_name }));
      if (accounts.length) filter = jira.isMyClient(accounts); else note = 'No accounts stored yet — refresh the Account Health Dashboard first so there is a list of your clients to match.';
    }
    // When a scope can't be applied, show nothing rather than silently showing everyone's tickets.
    const r = note ? { total: 0, issues: [] } : db.searchJiraIssues({ q, project: req.query.project || null, openOnly: req.query.open === '1', limit: Number(req.query.limit) || 25, filter, sort: ['created', 'open'].includes(req.query.sort) ? req.query.sort : null, dir: req.query.dir });
    res.json({ ...r, note, jiraUrl: q ? jira.searchUrl(q) : null });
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
