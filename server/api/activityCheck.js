const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const { REPORTS_ROOT } = require('../automation/activityCheckJob');

/** jobIds are UUIDs — reject anything else before it touches the filesystem. */
function readReport(jobId) {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const file = path.join(REPORTS_ROOT, jobId, 'report.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// GET /api/activity-check/:jobId — per-community verdicts + evidence
router.get('/:jobId', (req, res) => {
  try {
    const report = readReport(req.params.jobId);
    if (!report) return res.status(404).json({ error: 'No activity report found for this job (has it completed yet?)' });
    res.json(report);
  } catch (err) {
    console.error('[activity-check GET /:jobId] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
