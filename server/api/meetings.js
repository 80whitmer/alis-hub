const express = require('express');
const router = express.Router();
const { sweep, status, dismiss } = require('../services/meetingSweep');

// Meeting-notes inbox: proposals found by sweeping the Drive folder.
// Read/dismiss only — creating tasks/notes goes through /api/tasks.
router.get('/', (req, res) => {
  try { res.json(status()); } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/sweep', async (req, res) => {
  try {
    const days = Number(req.body?.lookbackDays);
    await sweep(Number.isFinite(days) && days > 0 && days <= 365 ? { lookbackDays: days } : {});
    res.json(status());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/:fileId/dismiss', (req, res) => {
  if (!/^[\w-]+$/.test(req.params.fileId)) return res.status(400).json({ error: 'invalid file id' });
  try { dismiss(req.params.fileId); res.json({ ok: true }); } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
