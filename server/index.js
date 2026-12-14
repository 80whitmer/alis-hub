require('dotenv').config();
const express = require('express');
const cors    = require('cors');

const { initDb }    = require('./db/database');
const jobsRouter    = require('./api/jobs');
const streamRouter  = require('./api/stream');
const hubspotRouter = require('./api/hubspot');
const qbrRouter     = require('./api/qbr');
const wellnessRouter = require('./api/wellness');
const companyHostsRouter = require('./api/companyHosts');
const usageAuditRouter = require('./api/usageAudit');
const crmIdAuditRouter = require('./api/crmIdAudit');
const crmIdAuditBulkRouter = require('./api/crmIdAuditBulk');
const auditHistoryRouter = require('./api/auditHistory');
const acuityHistoryRouter = require('./api/acuityHistory');
const evalHistoryRouter = require('./api/evalHistory');
const evalAnswerAnalysisRouter = require('./api/evalAnswerAnalysis');
const activityCheckRouter = require('./api/activityCheck');
const retCarePointsRouter = require('./api/retCarePoints');
const medCartReportRouter = require('./api/medCartReport');
const abstCrosswalkRouter = require('./api/abstCrosswalk');
const alertSubscriptionsRouter = require('./api/alertSubscriptions');
const organicAddRouter = require('./api/organicAdd');
const movedOutBillingRouter = require('./api/movedOutBilling');
const residentPhotosRouter = require('./api/residentPhotos');
const evaluationsRouter = require('./api/evaluations');
const accountHealthRouter = require('./api/accountHealth');
const teamAmRouter = require('./api/teamAm');
const googleCalendarRouter = require('./api/googleCalendar');
const internalTicketsRouter = require('./api/internalTickets');
const pinnedNotesRouter = require('./api/pinnedNotes');
const accountTruthRouter = require('./api/accountTruth');
const tasksRouter = require('./api/tasks');
const aiRouter = require('./api/ai');
const meetingsRouter = require('./api/meetings');
const { startBackgroundSweep } = require('./services/meetingSweep');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: 'http://localhost:5173' }));
// Default 100kb is too small for a base64-encoded PDF upload (the aging-
// report import sends the file as base64 in the JSON body, same transport
// AccountHealthImport already uses for its JSON upload) — 10mb comfortably
// covers a much larger report than the ~30KB/9-page one this was built
// against.
// 25mb — base64-encoding a PDF inflates its size by ~37%, and the
// Customer Aging Report upload (server/api/accountHealth.js,
// server/api/teamAm.js) sends the whole file as one JSON body; 10mb left
// too little headroom for a larger real-world report.
app.use(express.json({ limit: '25mb' }));

app.use('/api/jobs',    jobsRouter);
app.use('/api/stream',  streamRouter);
app.use('/api/hubspot', hubspotRouter);
app.use('/api/qbr',     qbrRouter);
app.use('/api/wellness', wellnessRouter);
app.use('/api/company-hosts', companyHostsRouter);
app.use('/api/usage-audit', usageAuditRouter);
app.use('/api/crm-id-audit', crmIdAuditRouter);
app.use('/api/crm-id-audit-bulk', crmIdAuditBulkRouter);
app.use('/api/audit-history', auditHistoryRouter);
app.use('/api/acuity-history', acuityHistoryRouter);
app.use('/api/eval-history', evalHistoryRouter);
app.use('/api/eval-answer-analysis', evalAnswerAnalysisRouter);
app.use('/api/activity-check', activityCheckRouter);
app.use('/api/ret-care-points', retCarePointsRouter);
app.use('/api/med-cart-report', medCartReportRouter);
app.use('/api/abst-crosswalk', abstCrosswalkRouter);
app.use('/api/alert-subscriptions', alertSubscriptionsRouter);
app.use('/api/organic-add', organicAddRouter);
app.use('/api/moved-out-billing', movedOutBillingRouter);
app.use('/api/resident-photos', residentPhotosRouter);
app.use('/api/evaluations', evaluationsRouter);
app.use('/api/account-health', accountHealthRouter);
app.use('/api/team-am', teamAmRouter);
app.use('/api/google', googleCalendarRouter);
app.use('/api/internal-tickets', internalTicketsRouter);
app.use('/api/pinned-notes', pinnedNotesRouter);
app.use('/api/account-truth', accountTruthRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/ai', aiRouter);
app.use('/api/meetings', meetingsRouter);
app.use('/api/readai', require('./api/readai'));
app.use('/api/connections', require('./api/connections'));
app.use('/api/atlassian', require('./api/atlassian'));
app.use('/api/gmail', require('./api/gmail'));
app.get('/api/health', (_, res) => res.json({ ok: true, ts: Date.now() }));

// Error handler middleware — must be last
app.use((err, req, res, next) => {
  console.error('[Express Error Handler]', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`\n🚀  alis-hub server running at http://localhost:${PORT}\n`);
    startBackgroundSweep();
    require('./services/jira').startBackgroundSweep();
    require('./services/gmail').startBackgroundSweep();
  });
}).catch(err => {
  console.error('Failed to initialize DB:', err);
  process.exit(1);
});
