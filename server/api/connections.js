const express = require('express');
const router = express.Router();
const db = require('../db/database');
const readAi = require('../services/readAi');
const meetingSweep = require('../services/meetingSweep');
const accountSignals = require('../services/accountSignals');
const jira = require('../services/jira');
const { loadTokens, grantedScopes } = require('../services/googleAuth');
const gmail = require('../services/gmail');

// Which outside systems the hub can reach, and what the AI layer has been doing.
// Never returns tokens or keys — only whether they exist.
router.get('/', (req, res) => {
  try {
    const days = 7;
    const usage = db.summarizeAiCalls(new Date(Date.now() - days * 86400000).toISOString());
    const sweep = meetingSweep.status();
    res.json({
      connections: [
        { key: 'gemini', label: 'Gemini', connected: !!(process.env.GEMINI_API_KEY || '').trim(), detail: `Model ${process.env.GEMINI_MODEL || 'gemini-3.5-flash'} · key in server/.env`, connectUrl: null },
        { key: 'hubspot', label: 'HubSpot', connected: !!(process.env.HUBSPOT_PRIVATE_APP_TOKEN || '').trim(), detail: 'Private app token in server/.env', connectUrl: null },
        { key: 'google', label: 'Google (Calendar + Drive, read-only)', connected: !!loadTokens() && grantedScopes().some((x) => x.endsWith('drive.readonly')), detail: loadTokens() ? `Granted: ${grantedScopes().map((x) => x.split('/').pop().replace('.readonly', '')).join(', ') || 'unknown'}` : 'Meeting-notes folder sweep', connectUrl: '/api/google/oauth/start' },
        { key: 'readai', label: 'Read AI', connected: readAi.isConnected(), detail: 'Meetings and transcripts via MCP, read-only', connectUrl: '/api/readai/oauth/start' },
        { key: 'atlassian', label: 'Atlassian (Jira, read-only)', connected: jira.conn.isConnected(), detail: `${jira.status().site} · projects ${jira.status().projects.join(', ')} · ODM request status per account`, connectUrl: '/api/atlassian/oauth/start' },
        { key: 'gmail', label: 'Gmail (metadata only, read-only)', connected: gmail.hasScope(), detail: gmail.hasScope() ? 'Dates, direction and counts per account; no message bodies, nothing sent to AI' : 'Approve Gmail access with the Google link above (one re-consent covers all Google scopes)', connectUrl: '/api/google/oauth/start' },
      ],
      sweep: { last: sweep.last, running: sweep.running, pending: sweep.pending.length },
      gmail: { last: gmail.status().last, running: gmail.status().running },
      jira: { last: jira.status().last, running: jira.status().running },
      ai: { windowDays: days, ...usage },
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Timeline of dated signals (meetings today) for one HubSpot company id.
router.get('/signals/:companyId', (req, res) => {
  if (!/^\d+$/.test(req.params.companyId)) return res.status(400).json({ error: 'invalid company id' });
  try { res.json({ signals: accountSignals.timeline(req.params.companyId) }); } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
