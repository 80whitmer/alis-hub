const { createMcpConnection } = require('./mcpClient');

/**
 * Read AI MCP client (https://api.read.ai/mcp). Sign-in/token plumbing lives
 * in mcpClient.js. Only the READ-ONLY tools list_meetings / get_meeting_by_id
 * are ever called; the write tools (folders, sharing, create_meeting_agent...)
 * never are.
 */
const MCP_URL = process.env.READAI_MCP_URL || 'https://api.read.ai/mcp';
const conn = createMcpConnection({ label: 'Read AI', url: MCP_URL, storeName: 'readai-oauth.json', redirectPath: '/api/readai/oauth/callback', redirectEnv: 'READAI_REDIRECT_URI', scope: 'mcp:execute offline_access' });
const { isConnected, startAuth, finishAuth, withClient, callJson } = conn;

/** Meetings started on/after `sinceIso` (id, title, start time, report URL, access level). Newest pages first, all pages. */
async function listMeetingsSince(sinceIso) {
  return withClient(async (client) => {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 30; page++) {
      const r = await callJson(client, 'list_meetings', { limit: 10, start_datetime_gte: sinceIso, ...(cursor ? { cursor } : {}) });
      const rows = r.data || [];
      out.push(...rows);
      if (!r.has_more || !rows.length) break;
      cursor = rows[rows.length - 1].id;
    }
    return out;
  });
}

/** Full meeting with transcript text ("[Speaker]: line" per turn). */
async function getMeetingTranscript(id) {
  return withClient(async (client) => {
    const m = await callJson(client, 'get_meeting_by_id', { id, expand: ['transcript'] });
    return { meeting: m, text: String(m.transcript?.text || '') };
  });
}

module.exports = { isConnected, startAuth, finishAuth, listMeetingsSince, getMeetingTranscript, MCP_URL, conn };
