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
  const [mail, setMail] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setSignals(null); setMail(null);
    if (!id) return undefined;
    fetch(`/api/connections/signals/${id}`)
      .then((r) => (r.ok ? r.json() : { signals: [] }))
      .then((d) => { if (!cancelled) setSignals(d.signals || []); })
      .catch(() => { if (!cancelled) setSignals([]); });
    fetch(`/api/gmail/company/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setMail(d); })
      .catch(() => { if (!cancelled) setMail(null); });
    return () => { cancelled = true; };
  }, [id]);

  if (!id || signals == null) return null;
  const ago = (d) => (d == null ? 'never' : d === 0 ? 'today' : `${d}d ago`);
  const shown = open ? signals : signals.slice(0, 3);

  return (
    <section className="mb-4 border border-neutral-200 rounded-lg bg-white p-3" aria-label="Account timeline">
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide">Timeline</h3>
        <span className="text-xs text-neutral-400">meetings, Jira requests and email activity matched to this account</span>
      </div>
      {mail?.stats && (
        <div className="mb-2 text-xs text-neutral-600 bg-neutral-50 border border-neutral-200 rounded px-2 py-1.5" aria-label="Email correspondence">
          <span className="font-semibold text-neutral-500 uppercase tracking-wide mr-2">Email</span>
          client last wrote {ago(mail.stats.lastClientEmailDaysAgo)} · you last wrote {ago(mail.stats.lastEmailFromMeDaysAgo)} · {mail.stats.threadsLast90d} thread{mail.stats.threadsLast90d === 1 ? '' : 's'} in 90d
          {mail.stats.awaitingMyReply > 0 && <span className="text-red-700 ml-2">{mail.stats.awaitingMyReply} awaiting your reply</span>}
          {mail.stats.awaitingTheirReply > 0 && <span className="text-amber-700 ml-2">{mail.stats.awaitingTheirReply} awaiting theirs</span>}
          {!!mail.threads?.length && (
            <ul className="mt-1 space-y-0.5">
              {mail.threads.slice(0, 3).map((t) => (
                <li key={t.threadId} className="truncate">
                  <span className="text-neutral-400 tabular-nums mr-1">{String(t.lastAt).slice(0, 10)}</span>
                  <a href={t.url} target="_blank" rel="noreferrer" className="text-primary-600 hover:underline">{t.subject || '(no subject)'}</a>
                  <span className="text-neutral-400 ml-1">{t.lastDirection === 'in' ? '· they wrote last' : '· you wrote last'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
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
