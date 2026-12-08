import { useEffect, useState } from 'react';

/**
 * Timeline of dated signals for one account (customer meetings today; Jira
 * and Gmail join in later phases). Read-only. Summaries are Gemini's own
 * redacted summaries of the meeting, never transcripts.
 */
const SOURCE_LABEL = { drive: 'Meet notes', readai: 'Read AI', jira: 'Jira' };

export default function AccountTimeline({ account }) {
  const id = account?.hubspot_company_id;
  const [signals, setSignals] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSignals(null);
    if (!id) return undefined;
    fetch(`/api/connections/signals/${id}`)
      .then((r) => (r.ok ? r.json() : { signals: [] }))
      .then((d) => { if (!cancelled) setSignals(d.signals || []); })
      .catch(() => { if (!cancelled) setSignals([]); });
    return () => { cancelled = true; };
  }, [id]);

  if (!id || signals == null) return null;
  const shown = open ? signals : signals.slice(0, 3);

  return (
    <section className="mb-4 border border-neutral-200 rounded-lg bg-white p-3" aria-label="Account timeline">
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide">Timeline</h3>
        <span className="text-xs text-neutral-400">meetings and Jira requests matched to this account</span>
      </div>
      {!signals.length && (
        <p className="text-sm text-neutral-500">Nothing matched yet. Meetings attach by attendee email domain or company name in the notes; Jira requests by the ALIS subdomain on the issue.</p>
      )}
      <ol className="space-y-2">
        {shown.map((s) => (
          <li key={s.id} className="text-sm border-l-2 border-accent-500 pl-3">
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-neutral-500 tabular-nums">{s.occurredAt}</span>
              {s.url
                ? <a href={s.url} target="_blank" rel="noreferrer" className="font-medium text-primary-600 hover:underline truncate">{s.title || 'Meeting'}</a>
                : <span className="font-medium truncate">{s.title || 'Meeting'}</span>}
              <span className="ml-auto text-xs text-neutral-400 shrink-0">{SOURCE_LABEL[s.source] || s.source}</span>
            </div>
            {s.kind === 'jira_issue' && (
              <p className="mt-0.5 text-xs">
                <span className={`px-1.5 py-0.5 rounded border ${s.detail?.statusCategory === 'done' ? 'bg-green-50 border-green-300 text-green-700' : 'bg-amber-50 border-amber-300 text-amber-700'}`}>{s.detail?.status}</span>
                <span className="text-neutral-500 ml-2">{[s.detail?.requestType, s.detail?.assignee || 'unassigned'].filter(Boolean).join(' · ')}</span>
              </p>
            )}
            {s.detail?.summary && <p className="text-neutral-700 mt-0.5">{s.detail.summary}</p>}
            {!!s.detail?.blockers?.length && (
              <p className="text-xs text-red-700 mt-0.5">Blockers: {s.detail.blockers.join(' · ')}</p>
            )}
            {!!s.detail?.waitingOn?.length && (
              <p className="text-xs text-amber-700 mt-0.5">Waiting on: {s.detail.waitingOn.map((w) => `${w.who}: ${w.what}`).join(' · ')}</p>
            )}
          </li>
        ))}
      </ol>
      {signals.length > 3 && (
        <button type="button" className="mt-2 text-xs text-primary-600 hover:underline" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show fewer' : `Show all ${signals.length}`}
        </button>
      )}
    </section>
  );
}
