const express = require('express');
const router = express.Router();
const { isConnected, startAuth, finishAuth } = require('../services/readAi');

// GET /api/readai/oauth/status
router.get('/oauth/status', (req, res) => res.json({ connected: isConnected() }));

// GET /api/readai/oauth/start — open in a browser signed in to Read AI (one-time).
router.get('/oauth/start', async (req, res) => {
  try {
    const url = await startAuth();
    if (!url) return res.send('Read AI is already connected. You can close this tab.');
    res.redirect(url);
  } catch (err) { res.status(500).send(`Read AI sign-in failed: ${err.message}`); }
});

// GET /api/readai/oauth/callback — must match READAI_REDIRECT_URI (default http://localhost:<PORT>/api/readai/oauth/callback).
router.get('/oauth/callback', async (req, res) => {
  const { code, error } = req.query;
  if (error) return res.status(400).send(`Read AI returned an error: ${String(error).slice(0, 200)}`);
  if (!code) return res.status(400).send('Missing ?code from Read AI redirect');
  try {
    await finishAuth(String(code));
    res.send('Read AI connected. You can close this tab.');
  } catch (err) { res.status(500).send(`Token exchange failed: ${err.message}`); }
});

module.exports = router;
