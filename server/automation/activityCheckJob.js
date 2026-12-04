const fs = require('fs');
const path = require('path');
const {
  getCommunities, getStaff, getResidents, getRecordedCare, getObservations, getScheduledMedPassRecords,
} = require('../services/alisApiClient');
const { resolveCommunity } = require('../services/acuityHistory');
const { setJobStatus, setItemStatus, syncJobItems, getJob } = require('../db/database');
const { broadcast } = require('../api/broadcaster');

/**
 * "Confirm Activity Check" — before cancelling a community's ALIS, find out
 * whether anyone is still using it, so a bad hand-off between the outgoing and
 * incoming operator doesn't leave floor staff without their eMAR.
 *
 * Read-only. Per community it looks at four signals over the last N hours
 * (default 72):
 *   1. Staff logins   — /v1/export/staff `loginTime` (the LAST login per person,
 *                       UTC with no zone marker — confirmed against "now", Dec 2026).
 *   2. Med passes     — /v1/integration/orders/{id}/scheduledMedPassRecords, one
 *                       call per timeframe-day. A row with `utcPassDateTime` was
 *                       actually documented (passed | exception | prn); rows that
 *                       were scheduled but never passed stay status "new".
 *                       Deliberately NOT the monthly orderAdministration export:
 *                       that times out or 500s for any busy community.
 *   3. Care charting  — recordedCare rows with a recordedDateTime in the window.
 *   4. Resident notes — observations created in the window.
 *
 * Verdict (the thing the person running this acts on):
 *   CLEAR_TO_CANCEL — every signal read fine and nothing happened in the window.
 *   REACH_OUT       — ANY activity. Med passes = they are live on the eMAR; logins
 *                     or charting without med passes = they're in the system but
 *                     may be passing meds some other way. Either way, talk first.
 *   INCONCLUSIVE    — nothing seen, but a core signal (logins / med passes) could
 *                     not be read, so "nothing" isn't proof. Treat as reach out.
 * Errors never silently become "no activity".
 *
 * Output: one report.json per job (staff/resident names → on disk, gitignored).
 */
const REPORTS_ROOT = path.join(__dirname, 'activity-check-reports');
const TIMEFRAMES = ['AM', 'Noon', 'PM', 'HS'];
const LOOKBACK_FOR_LAST_SEEN_DAYS = 14;
const DAY_MS = 86400000;

const isCancelled = (jobId) => getJob(jobId)?.status === 'failed';
const asArray = (v) => (Array.isArray(v) ? v : (v?.items || []));
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// ALIS reports Windows zone names; Intl needs IANA ones.
const IANA_ZONE = {
  'pacific standard time': 'America/Los_Angeles', 'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix', 'central standard time': 'America/Chicago',
  'eastern standard time': 'America/New_York', 'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
};

/** ALIS timestamps arrive as "2026-12-04T16:22:49.0800000" — UTC, no "Z". */
function parseUtc(v) {
  if (!v) return null;
  const s = String(v);
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isNaN(t) ? null : t;
}

function localLabel(ms, timeZone) {
  if (ms == null) return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: IANA_ZONE[(timeZone || '').toLowerCase()] || 'UTC',
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(ms));
  } catch { return new Date(ms).toISOString(); }
}

/**
 * Pure: signals → verdict + plain-English reasons. Exported for testing.
 * signals = { logins, medPasses, careCharting, notes } — each
 *   { ok: boolean, count: number, error?: string }
 */
function classify(signals, { currentResidents = null } = {}) {
  const { logins, medPasses } = signals;
  const active = Object.entries(signals).filter(([, s]) => s.ok && s.count > 0).map(([k]) => k);
  const reasons = [];

  if (medPasses.ok && medPasses.count > 0) reasons.push(`${medPasses.count} med pass${medPasses.count === 1 ? '' : 'es'} documented in ALIS — the eMAR is being used.`);
  if (logins.ok && logins.count > 0) reasons.push(`${logins.count} staff member${logins.count === 1 ? '' : 's'} logged in.`);
  if (signals.careCharting.ok && signals.careCharting.count > 0) reasons.push(`${signals.careCharting.count} care tasks charted.`);
  if (signals.notes.ok && signals.notes.count > 0) reasons.push(`${signals.notes.count} resident notes written.`);

  if (active.length) {
    if (medPasses.ok && medPasses.count > 0 && medPasses.count24h === 0) {
      const hrs = medPasses.last ? Math.round((Date.now() - Date.parse(medPasses.last.at)) / 3600000) : null;
      reasons.push(`But none in the last 24 hours${hrs != null ? ` (last one ~${hrs}h ago)` : ''} — usage may have already stopped (a transition may be underway). Still confirm before cancelling.`);
    }
    if (!(medPasses.ok && medPasses.count > 0)) {
      reasons.push(medPasses.ok
        ? 'No med passes were documented, so they may be passing meds on paper or another system — but people are in ALIS, so confirm before cancelling.'
        : 'Med passes could not be read — do not assume they are not using the eMAR.');
    }
    return { verdict: 'REACH_OUT', reasons };
  }

  const unreadable = ['logins', 'medPasses'].filter((k) => !signals[k].ok);
  if (unreadable.length) {
    return { verdict: 'INCONCLUSIVE', reasons: [`No activity seen, but ${unreadable.join(' and ')} could not be read from ALIS (${unreadable.map((k) => signals[k].error).join('; ')}). Absence of data is not proof — treat as reach out.`] };
  }

  const out = ['No staff logins, med passes, care charting or resident notes in the window.'];
  if (currentResidents === 0) out.push('The community also has no current residents in ALIS.');
  return { verdict: 'CLEAR_TO_CANCEL', reasons: out };
}

/** Local schedule dates that can hold a pass made inside [fromMs, nowMs] (US zones are UTC-4…-10). */
function scheduleDates(fromMs, nowMs) {
  const out = [];
  for (let d = Math.floor(nowMs / DAY_MS) * DAY_MS; d >= Math.floor(fromMs / DAY_MS) * DAY_MS - DAY_MS; d -= DAY_MS) out.push(isoDay(d));
  return out; // newest first
}

/** Documented med passes (rows with a pass time) across the given dates; optionally stops at the first date that has any. */
async function pullMedPasses(host, communityId, dates, { stopAtFirstHit = false, onlySince = null } = {}) {
  const passes = [];
  for (const scheduleDate of dates) {
    for (const timeframeKey of TIMEFRAMES) {
      const rows = asArray(await getScheduledMedPassRecords(host, { communityId, scheduleDate, timeframeKey }));
      for (const r of rows) {
        const t = parseUtc(r.utcPassDateTime);
        if (t != null && (onlySince == null || t >= onlySince)) passes.push({ t, by: r.recordedByStaff || null, status: r.status });
      }
    }
    if (stopAtFirstHit && passes.length) break;
  }
  return passes;
}

async function safely(fn) {
  try { return { ok: true, ...(await fn()) }; }
  catch (err) { return { ok: false, count: 0, error: String(err.message || err).slice(0, 200) }; }
}

async function checkCommunity({ host, community, staffRows, observations, residents, cutoffMs, nowMs, emit }) {
  const id = community.communityId;
  const tz = community.timeZone;
  const label = community.communityName;
  const startDay = isoDay(cutoffMs - DAY_MS);
  const endDay = isoDay(nowMs);

  // 1 — logins. Only people who can actually log in; loginTime is each person's most recent one.
  const mine = staffRows.filter((s) => String(s.communityId) === String(id) && s.isActive && s.isLoginEnabled);
  const logins = await safely(async () => {
    const recent = mine
      .map((s) => ({ t: parseUtc(s.loginTime), name: [s.firstName, s.lastName].filter(Boolean).join(' '), role: s.jobRole || '' }))
      .filter((s) => s.t != null)
      .sort((a, b) => b.t - a.t);
    const inWindow = recent.filter((s) => s.t >= cutoffMs);
    return {
      count: inWindow.length, count24h: recent.filter((s) => s.t >= nowMs - DAY_MS).length, enabledStaff: mine.length,
      last: recent[0] ? { at: new Date(recent[0].t).toISOString(), local: localLabel(recent[0].t, tz), name: recent[0].name, role: recent[0].role } : null,
      who: inWindow.slice(0, 15).map((s) => ({ name: s.name, role: s.role, local: localLabel(s.t, tz) })),
    };
  });

  // 2 — med passes
  emit('progress', { message: `${label}: checking med passes…` });
  const medPasses = await safely(async () => {
    const passes = await pullMedPasses(host, id, scheduleDates(cutoffMs, nowMs), { onlySince: cutoffMs });
    passes.sort((a, b) => b.t - a.t);
    let last = passes[0] || null;
    let lastWithinDays = null;
    if (!last) {
      // Nothing in the window: how long has it actually been? Newest day first, stop at the first hit.
      const older = scheduleDates(nowMs - LOOKBACK_FOR_LAST_SEEN_DAYS * DAY_MS, cutoffMs);
      const hit = (await pullMedPasses(host, id, older, { stopAtFirstHit: true })).sort((a, b) => b.t - a.t)[0];
      if (hit) last = hit;
      lastWithinDays = LOOKBACK_FOR_LAST_SEEN_DAYS;
    }
    const byStaff = new Map();
    for (const p of passes) if (p.by) byStaff.set(p.by, (byStaff.get(p.by) || 0) + 1);
    return {
      count: passes.length,
      count24h: passes.filter((p) => p.t >= nowMs - DAY_MS).length,
      staffPassing: byStaff.size,
      topStaff: [...byStaff.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => ({ name, passes: n })),
      last: last ? { at: new Date(last.t).toISOString(), local: localLabel(last.t, tz), by: last.by } : null,
      lastSearchedBackDays: lastWithinDays, // set only when the window was empty
    };
  });

  // 3 — care charting (supporting)
  emit('progress', { message: `${label}: checking care charting and notes…` });
  const careCharting = await safely(async () => {
    const rows = asArray(await getRecordedCare(host, { communityId: id, careStartDate: startDay, careEndDate: endDay }));
    const times = rows.map((r) => parseUtc(r.recordedDateTime)).filter((t) => t != null);
    const inWindow = times.filter((t) => t >= cutoffMs);
    const last = times.length ? Math.max(...times) : null;
    return { count: inWindow.length, last: last ? { at: new Date(last).toISOString(), local: localLabel(last, tz) } : null };
  });

  // 4 — resident notes (supporting) — host-wide pull done once by the caller
  const notes = observations.ok
    ? (() => {
        const rows = observations.rows.filter((o) => String(o.communityId) === String(id));
        const times = rows.map((o) => parseUtc(o.createdAt)).filter((t) => t != null);
        const inWindow = times.filter((t) => t >= cutoffMs);
        const last = times.length ? Math.max(...times) : null;
        return { ok: true, count: inWindow.length, last: last ? { at: new Date(last).toISOString(), local: localLabel(last, tz) } : null };
      })()
    : { ok: false, count: 0, error: observations.error };

  const currentResidents = residents.ok ? residents.rows.filter((r) => String(r.communityId) === String(id)).length : null;
  const signals = { logins, medPasses, careCharting, notes };
  const { verdict, reasons } = classify(signals, { currentResidents });
  return { communityId: id, community: label, state: community.state, timeZone: tz, currentResidents, verdict, reasons, signals };
}

/**
 * payload: { companyName, companyHost, communities: [{name, communityId}], windowHours? (default 72) }
 * Emits SSE events: job_start | progress | item_start | item_done | item_fail | job_done
 */
async function runActivityCheckJob(jobId, payload) {
  const { companyName, companyHost, communities = [] } = payload;
  const emit = (event, data) => broadcast(jobId, event, data);
  const fail = (error) => { setJobStatus(jobId, 'failed', error); emit('job_error', { error }); };

  setJobStatus(jobId, 'running');
  if (!companyHost) return fail('ALIS Company Host is required — fill that field in before running the job.');
  const requested = communities.filter((c) => String(c.communityId || '').trim() || (c.name || '').trim());
  if (!requested.length) return fail('Add at least one community to check — this job never sweeps a whole account.');
  const windowHours = payload.windowHours === undefined || payload.windowHours === '' ? 72 : Number(payload.windowHours);
  if (!Number.isFinite(windowHours) || windowHours <= 0 || windowHours > 24 * 14) return fail('Look-back window must be between 1 and 336 hours.');

  let resolved;
  try {
    const all = asArray(await getCommunities(companyHost));
    const unmatched = [];
    resolved = [];
    for (const c of requested) {
      const found = resolveCommunity(all, c);
      if (found) resolved.push(found); else unmatched.push(c.communityId || c.name);
    }
    if (unmatched.length) return fail(`No community matching: ${unmatched.join(', ')} on host ${companyHost}. Nothing was checked — fix or remove those entries and re-run.`);
  } catch (err) {
    return fail(`Could not load communities: ${err.message}`);
  }

  const itemNames = resolved.map((c) => c.communityName);
  syncJobItems(jobId, itemNames);
  emit('job_start', { jobId, total: resolved.length, company: companyName });

  const nowMs = Date.now();
  const cutoffMs = nowMs - windowHours * 3600 * 1000;

  // Host-wide pulls shared by every community. Failures are recorded per signal, never thrown.
  emit('progress', { message: 'Pulling staff, residents and notes…' });
  const [staff, residents, observations] = await Promise.all([
    safely(async () => ({ rows: asArray(await getStaff(companyHost)), count: 0 })),
    safely(async () => ({ rows: asArray(await getResidents(companyHost)), count: 0 })),
    safely(async () => ({ rows: await getObservations(companyHost, { stopBeforeDate: new Date(cutoffMs - DAY_MS).toISOString() }), count: 0 })),
  ]);

  const results = [];
  for (const community of resolved) {
    if (isCancelled(jobId)) return emit('job_error', { error: 'Job was cancelled.' });
    const name = community.communityName;
    setItemStatus(jobId, name, 'running');
    emit('item_start', { name });
    try {
      const r = await checkCommunity({
        host: companyHost, community,
        // A failed staff pull must surface as "logins unreadable", not as zero logins.
        staffRows: staff.ok ? staff.rows : [], observations, residents, cutoffMs, nowMs, emit,
      });
      if (!staff.ok) {
        r.signals.logins = { ok: false, count: 0, error: staff.error };
        Object.assign(r, classify(r.signals, { currentResidents: r.currentResidents }));
      }
      results.push(r);
      emit('progress', { message: `${name}: ${r.verdict.replace(/_/g, ' ')}` });
      setItemStatus(jobId, name, 'success');
      emit('item_done', { name });
    } catch (err) {
      console.error(`[activity-check:${jobId}] ${name} failed:`, err);
      results.push({ communityId: community.communityId, community: name, verdict: 'INCONCLUSIVE', reasons: [`Check failed: ${err.message}`], signals: {} });
      setItemStatus(jobId, name, 'failed', err.message);
      emit('item_fail', { name, error: err.message });
    }
  }

  const outDir = path.join(REPORTS_ROOT, jobId);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({
    companyName, companyHost, windowHours,
    windowStart: new Date(cutoffMs).toISOString(), generatedAt: new Date(nowMs).toISOString(),
    results,
  }, null, 2));

  setJobStatus(jobId, 'done');
  emit('job_done', { jobId });
}

module.exports = { runActivityCheckJob, classify, parseUtc, scheduleDates, REPORTS_ROOT };
