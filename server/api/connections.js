const express = require('express');
const router = express.Router();
const db = require('../db/database');
const readAi = require('../services/readAi');
const meetingSweep = require('../services/meetingSweep');
const accountSignals = require('../services/accountSignals');
const jira = require('../services/jira');
const { loadTokens, grantedScopes } = require('../services/googleAuth');
const gmail = require('../services/gmail');

/** Issue counts and the most useful follow-ups, from stored rows (survives server restarts, unlike the in-memory last-run). */
function jiraStored() {
  const issues = db.listJiraIssues({ limit: 1000 });
  const mapped = issues.filter((i) => i.companyId);
  const unmappedHosts = new Map();
  for (const i of issues) if (!i.companyId) { const h = i.host || '(no ALIS URL on issue)'; unmappedHosts.set(h, (unmappedHosts.get(h) || 0) + 1); }
  return {
    total: issues.length, mapped: mapped.length, unmapped: issues.length - mapped.length,
    open: issues.filter((i) => i.statusCategory !== 'done').length,
    unassignedOpen: issues.filter((i) => i.statusCategory !== 'done' && !i.assignee).length,
    unmappedHosts: [...unmappedHosts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([host, issues]) => ({ host, issues })),
    recent: issues.slice(0, 8).map((i) => ({ key: i.key, summary: i.summary, status: i.status, statusCategory: i.statusCategory, assignee: i.assignee, mapped: !!i.companyId, updatedAt: i.updatedAt, url: i.url })),
  };
}

function gmailStored() {
  const threads = db.listEmailThreads({ limit: 5000 });
  const closed = db.getClosedEmailMap();
  return { threads: threads.length, accounts: new Set(threads.map((t) => t.companyId)).size, awaitingMyReply: threads.filter((t) => { const d = (Date.now() - new Date(t.lastAt).getTime()) / 86400000; return t.lastDirection === 'in' && d >= 2 && d <= 45 && !db.isEmailClosed(t, closed); }).length };
}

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
        { key: 'gmail', label: 'Gmail (metadata only, read-only)', connected: gmail.hasScope(), detail: gmail.hasScope() ? 'Dates, direction and counts per account; no message bodies. Subjects and company names go to Gemini only when you click Suggest with Gemini on the Tasks tab' : 'Approve Gmail access with the Google link above (one re-consent covers all Google scopes)', connectUrl: '/api/google/oauth/start' },
      ],
      sweep: {
        last: sweep.last, running: sweep.running, pending: sweep.pending.length, drive: sweep.drive, readAi: sweep.readAi,
        pendingMeetings: sweep.pending.slice(0, 12).map((m) => ({
          fileId: m.fileId, title: String(m.title || '').replace(/\s*-\s*Notes by Gemini\s*$/i, ''), meetingDate: m.meetingDate, url: m.url,
          proposals: m.analysis ? (m.analysis.tasks?.length || 0) + (m.analysis.waitingOn?.length || 0) + (m.analysis.notes?.length || 0) : 0,
        })),
      },
      gmail: { last: gmail.status().last, running: gmail.status().running, stored: gmailStored() },
      jira: { last: jira.status().last, running: jira.status().running, site: jira.status().site, projects: jira.status().projects, projectLinks: jira.status().projectLinks, stored: jiraStored() },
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
