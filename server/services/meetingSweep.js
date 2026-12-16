const { google } = require('googleapis');
const { getAuthorizedClient, loadTokens } = require('./googleAuth');
const { analyzeMeeting } = require('./ai/meetingAi');
const { getMyCompanies } = require('./hubspotTasks');
const db = require('../db/database');
const { getMeetingSweep, addMeetingSweep, listPendingMeetingSweeps, setMeetingSweepStatus, listMeetingSweepTitlesOnDate } = db;
const readAi = require('./readAi');
const accountSignals = require('./accountSignals');

/**
 * Sweeps one Google Drive folder (Google Meet's output: a subfolder per
 * meeting holding a "... - Notes by Gemini" Google Doc plus the recording)
 * for meeting notes, runs each NEW doc through the meeting-to-tasks
 * analyzer, and stores the proposals for review on the Tasks tab. It never
 * creates anything in HubSpot — a human checks rows and creates them.
 * Recordings (video) are ignored; only the notes docs are read. Read-only
 * Drive access (drive.readonly).
 *
 * Read AI (MCP) is a second source: once connected (/api/readai/oauth/start),
 * each sweep also pulls new Read AI meetings and runs their transcripts
 * through the same analyzer. Rows are keyed "readai-<meetingId>". A Read AI
 * meeting is skipped when a Drive notes doc for the same title/date already
 * exists, so a meeting recorded by both isn't proposed twice.
 */
const FOLDER_ID = process.env.MEETING_NOTES_FOLDER_ID || '1KtBBXUaXCtRiSbLohG54lDsQN6qonSn0';
const DEFAULT_LOOKBACK_DAYS = Number(process.env.MEETING_SWEEP_LOOKBACK_DAYS || 14);

const DOC = 'application/vnd.google-apps.document';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';

let last = { at: null, scanned: 0, added: 0, error: null };
let running = false;

async function listAll(drive, params) {
  const out = [];
  let pageToken;
  do {
    const { data } = await drive.files.list({ pageSize: 100, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true, ...params });
    out.push(...(data.files || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

/** Notes docs (and shortcuts to them) in the folder itself and in meeting subfolders created since `sinceIso`. */
async function findNotesDocs(drive, sinceIso) {
  const fields = 'nextPageToken, files(id, name, mimeType, createdTime, webViewLink, shortcutDetails)';
  const notesQuery = (parent) => `'${parent}' in parents and trashed=false and name contains 'Notes by Gemini' and (mimeType='${DOC}' or mimeType='${SHORTCUT}')`;
  const folders = await listAll(drive, { q: `'${FOLDER_ID}' in parents and trashed=false and mimeType='${FOLDER}' and createdTime > '${sinceIso}'`, fields: 'nextPageToken, files(id, name, createdTime)' });
  const docs = await listAll(drive, { q: `${notesQuery(FOLDER_ID)} and createdTime > '${sinceIso}'`, fields });
  for (const f of folders) docs.push(...await listAll(drive, { q: notesQuery(f.id), fields }));

  const byId = new Map();
  for (const d of docs) {
    if (d.mimeType === SHORTCUT) {
      if (d.shortcutDetails?.targetMimeType !== DOC) continue;
      byId.set(d.shortcutDetails.targetId, { id: d.shortcutDetails.targetId, name: d.name, createdTime: d.createdTime, url: `https://docs.google.com/document/d/${d.shortcutDetails.targetId}/edit` });
    } else {
      byId.set(d.id, { id: d.id, name: d.name, createdTime: d.createdTime, url: d.webViewLink });
    }
  }
  return [...byId.values()];
}

/** "Viva Senior Living - ALIS Sync - 2026/12/07 13:00 CST - Notes by Gemini" -> 2026-12-07 */
function meetingDateOf(doc) {
  const m = /(\d{4})\/(\d{2})\/(\d{2})/.exec(doc.name || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : String(doc.createdTime || '').slice(0, 10);
}

async function exportText(drive, fileId) {
  const { data } = await drive.files.export({ fileId, mimeType: 'text/plain' }, { responseType: 'text' });
  return String(data || '');
}

function driveHint(err) {
  const msg = String(err.message || err);
  if (/insufficient|scope|403/i.test(msg)) return 'Google Drive access has not been granted yet — open /api/google/oauth/start once (as aaron@go-alis.com) to approve read-only Drive access. If it still fails, enable the Google Drive API for the Google Cloud project.';
  return msg;
}

const norm = (t) => String(t || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Timeline/AI signals are a bonus: a failure here must never lose the proposals. */
async function saveSignals(args) {
  try { await accountSignals.recordMeetingSignals(args); } catch (e) { console.warn('[meetingSweep] signals skipped:', e.message); }
}

async function sweepDrive(result, lookbackDays) {
  const drive = google.drive({ version: 'v3', auth: getAuthorizedClient() });
  const since = new Date(Date.now() - lookbackDays * 86400000).toISOString();
  const docs = (await findNotesDocs(drive, since)).filter((d) => !getMeetingSweep(d.id));
  result.scanned += docs.length;
  if (!docs.length) return;
  const companyNames = (await getMyCompanies()).map((c) => c.name);
  for (const d of docs.sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)))) {
    try {
      const text = await exportText(drive, d.id);
      const meetingDate = meetingDateOf(d);
      const analysis = await analyzeMeeting({ transcript: text, meetingDate, companyNames, truncate: true });
      const actionable = analysis.tasks.length + analysis.waitingOn.length + analysis.notes.length > 0;
      await saveSignals({ fileId: d.id, title: d.name, meetingDate, url: d.url, analysis, attendeeText: text.slice(0, 4000), source: 'drive' });
      addMeetingSweep({ fileId: d.id, title: d.name, meetingDate, fileUrl: d.url, status: actionable ? 'pending' : 'empty', analysis: actionable ? analysis : null });
      if (actionable) result.added++;
    } catch (e) {
      // A too-short doc (empty notes) is final; anything else (Gemini busy, Drive blip) is retried next sweep.
      if (/Paste the meeting/.test(e.message)) addMeetingSweep({ fileId: d.id, title: d.name, meetingDate: meetingDateOf(d), fileUrl: d.url, status: 'empty' });
      else { result.error = `${d.name}: ${e.message}`; console.warn('[meetingSweep]', result.error); }
    }
  }
}

async function sweepReadAi(result, lookbackDays) {
  const since = new Date(Date.now() - lookbackDays * 86400000).toISOString();
  const key = (m) => `readai-${m.id}`;
  const meetings = (await readAi.listMeetingsSince(since)).filter((m) => m.access_level !== 'viewer_recap_only' && !getMeetingSweep(key(m)));
  result.scanned += meetings.length;
  if (!meetings.length) return;
  const companyNames = (await getMyCompanies()).map((c) => c.name);
  for (const m of meetings.sort((a, b) => a.start_time_ms - b.start_time_ms)) {
    const meetingDate = new Date(m.start_time_ms).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    const row = { fileId: key(m), title: m.title || 'Read AI meeting', meetingDate, fileUrl: m.report_url };
    try {
      const mine = norm(m.title);
      if (mine && listMeetingSweepTitlesOnDate(meetingDate).some((t) => norm(t).includes(mine))) { addMeetingSweep({ ...row, status: 'empty' }); continue; }
      const { text, meeting } = await readAi.getMeetingTranscript(m.id);
      const analysis = await analyzeMeeting({ transcript: text, meetingDate, companyNames, truncate: true });
      const actionable = analysis.tasks.length + analysis.waitingOn.length + analysis.notes.length > 0;
      // Attendee emails come from the meeting's metadata (never the transcript body).
      const { transcript: _t, ...meta } = meeting || {};
      await saveSignals({ fileId: key(m), title: row.title, meetingDate, url: row.fileUrl, analysis, attendeeText: JSON.stringify({ ...m, ...meta }), source: 'readai' });
      addMeetingSweep({ ...row, status: actionable ? 'pending' : 'empty', analysis: actionable ? analysis : null });
      if (actionable) result.added++;
    } catch (e) {
      if (/Paste the meeting/.test(e.message)) addMeetingSweep({ ...row, status: 'empty' });
      else { result.error = `${row.title}: ${e.message}`; console.warn('[meetingSweep]', result.error); }
    }
  }
}

/**
 * A meeting recorded by both Meet (Drive "Notes by Gemini") and Read AI shows up twice. Drive wins:
 * a Read AI row whose title matches a Drive row with an analysis on the same date is hidden, and its
 * timeline signals fold into the Drive meeting (companies only the Read AI copy matched, e.g. via
 * attendee emails, are kept). Idempotent. Returns how many Read AI duplicates were collapsed.
 */
function dedupeCrossSource() {
  const index = db.listMeetingSweepIndex();
  const drive = index.filter((r) => !r.fileId.startsWith('readai-') && r.hasAnalysis);
  let collapsed = 0;
  for (const r of index.filter((x) => x.fileId.startsWith('readai-'))) {
    const mine = norm(r.title);
    if (!mine) continue;
    const twin = drive.find((d) => d.meetingDate === r.meetingDate && norm(d.title).includes(mine));
    if (!twin) continue;
    const signals = db.listAccountSignalsBySource(r.fileId);
    if (r.status !== 'pending' && !signals.length) continue; // already collapsed
    if (r.status === 'pending') setMeetingSweepStatus(r.fileId, 'empty');
    for (const s of signals) {
      const ref = `${twin.fileId}|${s.companyId}`;
      if (!db.hasAccountSignal(ref)) db.upsertAccountSignal({ companyId: s.companyId, source: 'drive', kind: s.kind, occurredAt: s.occurredAt, title: s.title, detail: s.detail, url: s.url, sourceRef: ref });
      db.deleteAccountSignal(s.sourceRef);
    }
    collapsed++;
  }
  return collapsed;
}

async function sweep({ lookbackDays = DEFAULT_LOOKBACK_DAYS } = {}) {
  if (running) return { ...last, running: true };
  running = true;
  const result = { at: new Date().toISOString(), scanned: 0, added: 0, error: null };
  try {
    await accountSignals.backfillFromSweeps().catch(() => {});
    if (!loadTokens() && !readAi.isConnected()) throw new Error('No meeting source connected — open /api/google/oauth/start (Drive) and/or /api/readai/oauth/start (Read AI) once.');
    if (loadTokens()) {
      try { await sweepDrive(result, lookbackDays); } catch (e) { result.error = driveHint(e); console.warn('[meetingSweep] Drive sweep failed:', e.message); }
    }
    if (readAi.isConnected()) {
      try { await sweepReadAi(result, lookbackDays); } catch (e) { result.error = `Read AI: ${e.message}`; console.warn('[meetingSweep] Read AI sweep failed:', e.message); }
    }
    try { dedupeCrossSource(); } catch (e) { console.warn('[meetingSweep] dedupe skipped:', e.message); }
  } catch (e) {
    result.error = e.message;
  } finally {
    last = result;
    running = false;
  }
  return result;
}

function status() {
  return { folderId: FOLDER_ID, connected: !!loadTokens() || readAi.isConnected(), drive: !!loadTokens(), readAi: readAi.isConnected(), running, last, pending: listPendingMeetingSweeps() };
}

/** Background sweep: shortly after startup, then every `minutes`. 0 disables. Quietly skipped until Google is connected. */
function startBackgroundSweep() {
  const minutes = Number(process.env.MEETING_SWEEP_MINUTES ?? 30);
  if (!minutes || minutes < 0) return;
  const tick = () => { if (loadTokens() || readAi.isConnected()) sweep().catch(() => {}); };
  setTimeout(tick, 30 * 1000).unref();
  setInterval(tick, minutes * 60 * 1000).unref();
}

module.exports = { dedupeCrossSource, sweep, status, startBackgroundSweep, dismiss: (fileId) => setMeetingSweepStatus(fileId, 'reviewed') };
