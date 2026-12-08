const { oauthRouter } = require('../services/mcpClient');
const readAi = require('../services/readAi');

// /oauth/status, /oauth/start, /oauth/callback — the callback must match READAI_REDIRECT_URI
// (default http://localhost:<PORT>/api/readai/oauth/callback).
module.exports = oauthRouter(readAi.conn);
