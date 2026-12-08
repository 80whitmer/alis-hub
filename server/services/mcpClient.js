const fs = require('fs');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError } = require('@modelcontextprotocol/sdk/client/auth.js');

/**
 * Shared MCP-client plumbing. alis-hub is itself the MCP client: it signs in
 * to a remote MCP server once via OAuth (dynamic client registration + PKCE,
 * handled by the MCP SDK), keeps the tokens under server/auth/ (git-ignored),
 * and then calls READ-ONLY tools. One connection object per provider
 * (Read AI today; Atlassian is a config away).
 *
 *   const conn = createMcpConnection({ label: 'Read AI', url, storeName: 'readai-oauth.json', redirectPath: '/api/readai/oauth/callback', redirectEnv: 'READAI_REDIRECT_URI' });
 *   conn.isConnected(); await conn.startAuth(); await conn.finishAuth(code);
 *   await conn.withClient((client) => conn.callJson(client, 'tool_name', args));
 */
function createMcpConnection({ label, url, storeName, redirectPath, redirectEnv, clientName = 'alis-hub', scope }) {
  const STORE = path.join(__dirname, '..', 'auth', storeName);

  const redirectUri = () => (redirectEnv && process.env[redirectEnv]) || `http://localhost:${process.env.PORT || 3000}${redirectPath}`;
  const readStore = () => { try { return JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { return {}; } };
  const writeStore = (patch) => {
    fs.mkdirSync(path.dirname(STORE), { recursive: true });
    fs.writeFileSync(STORE, JSON.stringify({ ...readStore(), ...patch }, null, 2));
  };

  /** File-backed OAuthClientProvider; captures the authorize URL instead of opening a browser. */
  function makeProvider() {
    const provider = {
      authUrl: null,
      get redirectUrl() { return redirectUri(); },
      get clientMetadata() {
        return { client_name: clientName, redirect_uris: [redirectUri()], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(scope ? { scope } : {}) };
      },
      clientInformation: () => readStore().client,
      saveClientInformation: (client) => writeStore({ client }),
      tokens: () => readStore().tokens,
      saveTokens: (tokens) => writeStore({ tokens }),
      saveCodeVerifier: (codeVerifier) => writeStore({ codeVerifier }),
      codeVerifier: () => readStore().codeVerifier,
      // OAuth `state`: the SDK only sends one if the provider supplies it, and servers
      // (Read AI) reject a missing/short value as invalid_state. 32 hex chars of entropy.
      state: () => require('crypto').randomBytes(16).toString('hex'),
      redirectToAuthorization: (u) => { provider.authUrl = u.toString(); },
    };
    return provider;
  }

  const isConnected = () => !!readStore().tokens?.access_token;

  /** Returns the authorize URL to send the browser to (starts a fresh sign-in), or null if already signed in. */
  async function startAuth() {
    const provider = makeProvider();
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider });
    const client = new Client({ name: clientName, version: '1.0.0' });
    try {
      await client.connect(transport);
      await client.close();
      return null;
    } catch (e) {
      if (!(e instanceof UnauthorizedError) && !provider.authUrl) throw e;
      if (!provider.authUrl) throw new Error(`${label} did not return a sign-in URL`);
      return provider.authUrl;
    }
  }

  /**
   * Exchanges the callback code for tokens. Deliberately stateless: the PKCE verifier and
   * registered client live in the token file, so a fresh transport can finish a sign-in that
   * was started before a dev-server restart (nodemon restarts on any file change).
   */
  async function finishAuth(code) {
    if (!readStore().codeVerifier) throw new Error(`No ${label} sign-in in progress — start again from the connect link`);
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: makeProvider() });
    await transport.finishAuth(code);
  }

  async function withClient(fn) {
    if (!isConnected()) throw new Error(`${label} is not connected — sign in once from the Connections page.`);
    const client = new Client({ name: clientName, version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: makeProvider() }));
    try { return await fn(client); } finally { await client.close().catch(() => {}); }
  }

  /** Calls a tool and parses its text content as JSON. */
  async function callJson(client, name, args) {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    if (res.isError) throw new Error(`${label} ${name}: ${text.slice(0, 200)}`);
    try { return JSON.parse(text); } catch { throw new Error(`${label} ${name}: unexpected response`); }
  }

  return { label, url, isConnected, startAuth, finishAuth, withClient, callJson };
}

/** Express routes (status/start/callback) for a connection, mounted at /api/<name>. */
function oauthRouter(conn) {
  const router = require('express').Router();
  router.get('/oauth/status', (req, res) => res.json({ connected: conn.isConnected() }));
  router.get('/oauth/start', async (req, res) => {
    try {
      const u = await conn.startAuth();
      if (!u) return res.send(`${conn.label} is already connected. You can close this tab.`);
      res.redirect(u);
    } catch (err) { res.status(500).send(`${conn.label} sign-in failed: ${err.message}`); }
  });
  router.get('/oauth/callback', async (req, res) => {
    const { code, error } = req.query;
    if (error) return res.status(400).send(`${conn.label} returned an error: ${String(error).slice(0, 200)}`);
    if (!code) return res.status(400).send(`Missing ?code from ${conn.label} redirect`);
    try {
      await conn.finishAuth(String(code));
      res.send(`${conn.label} connected. You can close this tab.`);
    } catch (err) { res.status(500).send(`Token exchange failed: ${err.message}`); }
  });
  return router;
}

module.exports = { createMcpConnection, oauthRouter };
