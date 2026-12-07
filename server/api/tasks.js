const express = require('express');
const router = express.Router();
const { getMyCompanies, listOpenTasks, createTask, updateTask } = require('../services/hubspotTasks');

// Tasks tab — open HubSpot tasks for my accounts, plus capture/edit/complete.
// Deliberately no DELETE: complete-only, so a fat-finger can't remove a HubSpot record.

function send(err, res, next) {
  if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
  next(err);
}

router.get('/', async (req, res, next) => {
  try { res.json(await listOpenTasks()); } catch (err) { send(err, res, next); }
});

router.get('/companies', async (req, res, next) => {
  try { res.json({ companies: await getMyCompanies({ force: req.query.refresh === '1' }) }); } catch (err) { send(err, res, next); }
});

router.post('/', async (req, res, next) => {
  try {
    const { subject, body, dueAt, priority, companyId } = req.body || {};
    if (companyId && !/^\d+$/.test(String(companyId))) return res.status(400).json({ error: 'companyId must be numeric' });
    res.status(201).json(await createTask({ subject, body, dueAt, priority, companyId }));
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
