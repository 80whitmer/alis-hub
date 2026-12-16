const express = require('express');
const router = express.Router();
const { getKpiMetricHistory } = require('../db/database');
const { getTaskActivity, getMyCompanies, listOpenTasks, createTask, updateTask, completeTasks, createNote } = require('../services/hubspotTasks');

// Tasks tab — open HubSpot tasks for my accounts, plus capture/edit/complete.
// Deliberately no DELETE: complete-only, so a fat-finger can't remove a HubSpot record.

function send(err, res, next) {
  if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
  next(err);
}

router.get('/', async (req, res, next) => {
  try { res.json(await listOpenTasks()); } catch (err) { send(err, res, next); }
});

// Daily open / overdue / closed-last-7-days points, oldest first, keyed by metric.
router.get('/history', (req, res) => {
  try { res.json({ history: getKpiMetricHistory('tasks', 'portfolio') }); } catch (err) { res.status(500).json({ error: err.message }); }
});

// Per-task opened/closed dates (last 12 months) for the calendar heatmaps.
router.get('/activity', async (req, res, next) => {
  try { res.json({ items: await getTaskActivity({ force: req.query.refresh === '1' }) }); } catch (err) { send(err, res, next); }
});

router.get('/companies',async (req, res, next) => {
  try { res.json({ companies: await getMyCompanies({ force: req.query.refresh === '1' }) }); } catch (err) { send(err, res, next); }
});

router.post('/', async (req, res, next) => {
  try {
    const { subject, body, dueAt, priority, companyId } = req.body || {};
    if (companyId && !/^\d+$/.test(String(companyId))) return res.status(400).json({ error: 'companyId must be numeric' });
    res.status(201).json(await createTask({ subject, body, dueAt, priority, companyId }));
  } catch (err) { send(err, res, next); }
});

// Bulk complete (the Overdue multi-select). Still complete-only — no delete.
router.post('/bulk-complete', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) return res.status(400).json({ error: 'ids is required' });
    if (ids.length > 1000) return res.status(400).json({ error: 'Too many tasks at once (max 1000)' });
    if (!ids.every((id) => /^\d+$/.test(id))) return res.status(400).json({ error: 'task ids must be numeric' });
    res.json(await completeTasks([...new Set(ids)]));
  } catch (err) { send(err, res, next); }
});

// Create a note on a company (used by the meeting-to-tasks proposals).
router.post('/notes', async (req, res, next) => {
  try {
    res.status(201).json(await createNote({ companyId: req.body?.companyId, body: req.body?.body }));
  } catch (err) { send(err, res, next); }
});

router.patch('/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'task id must be numeric' });
    const { subject, body, dueAt, priority, status } = req.body || {};
    res.json(await updateTask(req.params.id, { subject, body, dueAt, priority, status }));
  } catch (err) { send(err, res, next); }
});

module.exports = router;
