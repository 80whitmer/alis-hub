/**
 * Thin Gemini wrapper — one function, structured JSON out. Key comes from
 * GEMINI_API_KEY in server/.env and never leaves the server. Callers must
 * pass already-redacted data (see redact.js); this layer does not filter.
 *
 * Retries once on 429/503 (Gemini sheds load in spikes), then falls back to
 * the lite model. Model names are settings, not code: GEMINI_MODEL and
 * GEMINI_FALLBACK_MODEL in .env override the defaults.
 */
const DEFAULT_MODEL = 'gemini-3.5-flash';
const DEFAULT_FALLBACK = 'gemini-3.5-flash-lite';
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function callOnce(model, body, key) {
  const res = await fetch(`${BASE}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/** Returns the parsed JSON object the model produced for `schema`. Throws an Error with a statusCode on failure. */
async function generateJson({ system, prompt, schema, temperature = 0.2, feature = 'unknown' }) {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) throw Object.assign(new Error('GEMINI_API_KEY is not set in server/.env'), { statusCode: 503 });

  const body = {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature, maxOutputTokens: 16384 },
  };
  const primary = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const fallback = process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK;

  let last; let usedModel = primary;
  const t0 = Date.now();
  for (const [model, delay] of [[primary, 0], [primary, 1500], [fallback, 0]]) {
    if (delay) await sleep(delay);
    usedModel = model;
    try { last = await callOnce(model, body, key); }
    catch (e) { last = { status: 0, data: { error: { message: e.message } } }; }
    if (last.status === 200) break;
    if (![0, 429, 503].includes(last.status)) break; // auth/validation errors won't improve on retry
  }
  const usage = last.data?.usageMetadata || {};
  const log = (ok, error) => { try { require('../../db/database').recordAiCall({ feature, model: usedModel, ok, ms: Date.now() - t0, promptTokens: usage.promptTokenCount, outputTokens: usage.candidatesTokenCount, error }); } catch { /* logging must never break a call */ } };
  if (last.status !== 200) {
    const msg = last.data?.error?.message || 'unknown error';
    log(false, `${last.status || 'network'}: ${msg}`);
    throw Object.assign(new Error(`Gemini request failed (${last.status || 'network'}): ${msg}`), { statusCode: 502 });
  }
  const text = (last.data.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  try { const parsed = JSON.parse(text); log(true); return parsed; }
  catch { log(false, 'invalid JSON'); throw Object.assign(new Error('Gemini returned a response that was not valid JSON'), { statusCode: 502 }); }
}

module.exports = { generateJson };
