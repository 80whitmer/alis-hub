const express = require('express');
const router = express.Router();
const db = require('../db/database');
const readAi = require('../services/readAi');
const meetingSweep = require('../services/meetingSweep');
const accountSignals = require('../services/accountSignals');
const { loadTokens } = require('../services/googleAuth');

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
        { key: 'google', label: 'Google (Calendar + Drive, read-only)', connected: !!loadTokens(), detail: 'Meeting-notes folder sweep', connectUrl: '/api/google/oauth/start' },
        { key: 'readai', label: 'Read AI', connected: readAi.isConnected(), detail: 'Meetings and transcripts via MCP, read-only', connectUrl: '/api/readai/oauth/start' },
        { key: 'atlassian', label: 'Atlassian (Jira + Confluence)', connected: false, planned: true, detail: 'Planned — Phase 2', connectUrl: null },
        { key: 'gmail', label: 'Gmail', connected: false, planned: true, detail: 'Planned — Phase 3 (metadata only)', connectUrl: null },
      ],
      sweep: { last: sweep.last, running: sweep.running, pending: sweep.pending.length },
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
