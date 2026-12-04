import { useEffect, useState } from 'react';

/**
 * Results of a completed "Confirm Activity Check" job (server/api/activityCheck.js).
 * One card per community with a plain verdict first and the evidence underneath.
 * Shared by the Jobs drawer and the full job page.
 */
const VERDICT = {
  CLEAR_TO_CANCEL: {
    label: 'Clear to cancel',
    sub: 'No staff logins, med passes, charting or notes in the window.',
    card: 'border-emerald-300 bg-emerald-50/60',
    chip: 'bg-emerald-600 text-white',
  },
  REACH_OUT: {
    label: 'Reach out first',
    sub: 'Someone is still using ALIS — confirm with the community before cancelling.',
    card: 'border-amber-300 bg-amber-50/60',
    chip: 'bg-amber-600 text-white',
  },
  INCONCLUSIVE: {
    label: 'Could not confirm',
    sub: 'No activity seen, but a key signal could not be read. Treat as reach out.',
    card: 'border-red-300 bg-red-50/60',
    chip: 'bg-red-600 text-white',
  },
};

function Signal({ title, s, children }) {
  if (!s) return null;
  return (
    <div className="p-2 rounded bg-white border border-neutral-200 min-w-0">
      <p className="text-[11px] uppercase tracking-wide text-neutral-400">{title}</p>
      {s.ok === false ? (
        <p className="text-sm text-red-600 mt-1">Unavailable — {s.error}</p>
      ) : (
        <>
          <p className="text-lg font-semibold text-primary-900 leading-tight">{s.count}</p>
          <div className="text-xs text-neutral-500 mt-0.5">{children}</div>
        </>
      )}
    </div>
  );
}

export default function ActivityCheckReport({ jobId }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch(`/api/activity-check/${jobId}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `Failed to load (${r.status})`);
        setReport(data);
      })
      .catch((err) => setError(err.message));
  }, [jobId]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!report) return <p className="text-sm text-neutral-400">Loading report…</p>;

  return (
    <div className="space-y-3">
      <p className="text-xs text-neutral-500">
        {report.companyName} · activity in the last {report.windowHours} hours · checked {new Date(report.generatedAt).toLocaleString()}
      </p>
      {report.results.map((r) => {
        const v = VERDICT[r.verdict] || VERDICT.INCONCLUSIVE;
        const { logins, medPasses, careCharting, notes } = r.signals || {};
        return (
          <div key={r.communityId} className={`rounded border p-3 ${v.card}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-primary-900">{r.community}{r.state ? `, ${r.state}` : ''}</p>
                <p className="text-xs text-neutral-500">
                  {r.currentResidents != null ? `${r.currentResidents} current residents` : 'Resident count unavailable'}
                </p>
              </div>
              <span className={`shrink-0 px-2.5 py-1 rounded text-sm font-semibold ${v.chip}`}>{v.label}</span>
            </div>
            <ul className="mt-2 text-sm text-neutral-700 list-disc pl-5 space-y-0.5">
              {r.reasons.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
            <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-2">
              <Signal title="Staff logins" s={logins}>
                {logins?.enabledStaff != null && <p>of {logins.enabledStaff} with access · {logins.count24h} in last 24h</p>}
                {logins?.last && <p>Last: {logins.last.name} · {logins.last.local}</p>}
              </Signal>
              <Signal title="Med passes" s={medPasses}>
                <p>{medPasses?.count24h ?? 0} in last 24h{medPasses?.staffPassing ? ` · ${medPasses.staffPassing} staff` : ''}</p>
                {medPasses?.last
                  ? <p>Last: {medPasses.last.local}{medPasses.last.by ? ` · ${medPasses.last.by}` : ''}</p>
                  : <p>None in the last {medPasses?.lastSearchedBackDays || 14} days</p>}
              </Signal>
              <Signal title="Care tasks charted" s={careCharting}>
                {careCharting?.last && <p>Last: {careCharting.last.local}</p>}
              </Signal>
              <Signal title="Resident notes" s={notes}>
                {notes?.last && <p>Last: {notes.last.local}</p>}
              </Signal>
            </div>
          </div>
        );
      })}
      <p className="text-xs text-neutral-400">
        Read-only check. A staff member's login time is their most recent login. A med pass counts only once a staff
        member has documented it in ALIS (passed, exception or PRN) — scheduled-but-unrecorded doses do not count.
        This tells you what ALIS can see; it can't see paper MARs, so a quiet community is still worth a courtesy call if you have any doubt.
      </p>
    </div>
  );
}
