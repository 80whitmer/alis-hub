const express = require('express');
const router = express.Router();
const { analyzeTasks } = require('../services/ai/taskAi');
const { analyzeAccount } = require('../services/ai/accountAi');

// AI suggestions. Read-only: these endpoints return suggestions and never
// write to HubSpot — the client applies accepted ones via /api/tasks.
router.post('/tasks/:mode', async (req, res, next) => {
  try {
    res.json(await analyzeTasks(req.params.mode, req.body?.tasks));
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    next(err);
  }
});

router.post('/account/:mode', async (req, res, next) => {
  try {
    res.json(await analyzeAccount(req.params.mode, req.body?.account));
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    next(err);
  }
});

module.exports = router;
