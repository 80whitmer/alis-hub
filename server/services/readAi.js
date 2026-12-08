const fs = require('fs');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError } = require('@modelcontextprotocol/sdk/client/auth.js');

/**
 * Read AI MCP client (https://api.read.ai/mcp). alis-hub is itself the MCP
 * client here: it signs in to Read AI once via OAuth (dynamic client
 * registration + PKCE, handled by the MCP SDK), stores the tokens under
 * server/auth/ (git-ignored), and then calls the READ-ONLY tools
 * list_meetings / get_meeting_by_id. The write tools (folders, sharing,
 * create_meeting_agent...) are never called.
 */
const MCP_URL = process.env.READAI_MCP_URL || 'https://api.read.ai/mcp';
const STORE = path.join(__dirname, '..', 'auth', 'readai-oauth.json');

function redirectUri() {
  return process.env.READAI_REDIRECT_URI || `http://localhost:${process.env.PORT || 3000}/api/readai/oauth/callback`;
}

function readStore() { try { return JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { return {}; } }
function writeStore(patch) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify({ ...readStore(), ...patch }, null, 2));
}

/** File-backed OAuthClientProvider; captures the authorize URL instead of opening a browser. */
function makeProvider() {
  const provider = {
    authUrl: null,
    get redirectUrl() { return redirectUri(); },
    get clientMetadata() {
      return { client_name: 'alis-hub', redirect_uris: [redirectUri()], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
    },
    clientInformation: () => readStore().client,
    saveClientInformation: (client) => writeStore({ client }),
    tokens: () => readStore().tokens,
    saveTokens: (tokens) => writeStore({ tokens }),
    saveCodeVerifier: (codeVerifier) => writeStore({ codeVerifier }),
    codeVerifier: () => readStore().codeVerifier,
    redirectToAuthorization: (url) => { provider.authUrl = url.toString(); },
  };
  return provider;
}

const isConnected = () => !!readStore().tokens?.access_token;

let pending = null; // transport waiting for the OAuth callback

/** Returns the Read AI authorize URL to send the browser to (starts a fresh sign-in). */
async function startAuth() {
  const provider = makeProvider();
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
  const client = new Client({ name: 'alis-hub', version: '1.0.0' });
  try {
    await client.connect(transport);
    await client.close();
    return null; // already signed in
  } catch (e) {
    if (!(e instanceof UnauthorizedError) && !provider.authUrl) throw e;
    if (!provider.authUrl) throw new Error('Read AI did not return a sign-in URL');
    pending = transport;
    return provider.authUrl;
  }
}

async function finishAuth(code) {
  if (!pending) throw new Error('No Read AI sign-in in progress — start again from /api/readai/oauth/start');
  const t = pending; pending = null;
  await t.finishAuth(code);
}

async function withClient(fn) {
  if (!isConnected()) throw new Error('Read AI is not connected — open /api/readai/oauth/start once to sign in.');
  const client = new Client({ name: 'alis-hub', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: makeProvider() }));
  try { return await fn(client); } finally { await client.close().catch(() => {}); }
}

async function callJson(client, name, args) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  if (res.isError) throw new Error(`Read AI ${name}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { throw new Error(`Read AI ${name}: unexpected response`); }
}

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

module.exports = { isConnected, startAuth, finishAuth, listMeetingsSince, getMeetingTranscript, MCP_URL };
