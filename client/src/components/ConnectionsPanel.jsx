import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

/**
 * Two views of /api/connections:
 *  - ConnectionList: the sign-in / reconnect list. Lives in the Connections
 *    side panel (opened from Utilities or the page's "Manage connections").
 *  - ConnectionsOverview: the page itself, with room for what the sweeps are
 *    doing (meetings, Jira, Gmail) and Gemini usage.
 */
export const SUBTITLE = 'Sign in or reconnect the systems the hub reads from. Everything is read-only; nothing is written back without a click.';
const fmt = (n) => Number(n || 0).toLocaleString();
const when = (iso) => (iso ? new Date(iso).toLocaleString() : null);

export function useConnections() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => fetch('/api/connections').then(async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
    setData(d); setError('');
  }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load };
}

export function ConnectionList() {
  const { data, error } = useConnections();
  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!data) return <p className="text-sm text-neutral-500">Loading…</p>;
  return (
    <div className="bg-white border border-neutral-200 rounded-lg divide-y divide-neutral-100">
      {data.connections.map((c) => (
        <div key={c.key} className="flex items-center gap-3 px-4 py-3">
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${c.connected ? 'bg-green-500' : c.planned ? 'bg-neutral-300' : 'bg-amber-500'}`} aria-hidden />
          <div className="min-w-0">
            <div className="text-sm font-medium">{c.label}</div>
            <div className="text-xs text-neutral-500">{c.detail}</div>
          </div>
          <span className="ml-auto text-xs text-neutral-500 shrink-0">{c.connected ? 'Connected' : c.planned ? 'Planned' : 'Not connected'}</span>
          {c.connectUrl && (
            <a href={c.connectUrl} target="_blank" rel="noreferrer" className="text-xs px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-100 shrink-0">
              {c.connected ? 'Reconnect' : 'Connect'}
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

function Card({ title, right, children }) {
  return (
    <section className="bg-white border border-neutral-200 rounded-lg shadow-sm p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-neutral-800">{title}</h2>
        <div className="ml-auto flex items-center gap-2">{right}</div>
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, tone }) {
  return (
    <div className="min-w-[5.5rem]">
      <div className={`text-xl font-semibold tabular-nums ${tone || 'text-neutral-900'}`}>{value}</div>
      <div className="text-xs text-neutral-500">{label}</div>
    </div>
  );
}

function SweepButton({ url, onDone, label = 'Sweep now' }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <>
      {err && <span className="text-xs text-red-700">{err}</span>}
      <button type="button" disabled={busy} className="text-xs px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-100 disabled:opacity-50"
        onClick={async () => {
          setBusy(true); setErr('');
          try {
            const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);
            await onDone();
          } catch (e) { setErr(e.message); } finally { setBusy(false); }
        }}>
        {busy ? 'Sweeping…' : label}
      </button>
    </>
  );
}

const statusTone = (cat) => (cat === 'done' ? 'bg-green-50 border-green-300 text-green-700' : 'bg-amber-50 border-amber-300 text-amber-700');

function MeetingCard({ sweep, reload }) {
  const sources = [sweep.drive && 'Meet notes folder (Drive)', sweep.readAi && 'Read AI'].filter(Boolean);
  return (
    <Card title="Meeting sweep" right={<SweepButton url="/api/meetings/sweep" onDone={reload} />}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Stat label="awaiting review" value={sweep.pending} tone={sweep.pending ? 'text-primary-700' : undefined} />
        <Stat label="scanned last run" value={sweep.last?.at ? fmt(sweep.last.scanned) : '—'} />
        <Stat label="proposed last run" value={sweep.last?.at ? fmt(sweep.last.added) : '—'} />
      </div>
      <p className="text-xs text-neutral-500">
        {sources.length ? `Sources: ${sources.join(' and ')}.` : 'No meeting source connected.'}{' '}
        {sweep.last?.at ? `Last run ${when(sweep.last.at)}.` : 'Has not run since the server started (runs automatically every 30 minutes).'}
        {sweep.running && ' Running now…'}
      </p>
      {sweep.last?.error && <p className="text-xs text-red-700">{sweep.last.error}</p>}
      {!!sweep.pendingMeetings?.length && (
        <ul className="divide-y divide-neutral-100 border border-neutral-100 rounded">
          {sweep.pendingMeetings.map((m) => (
            <li key={m.fileId} className="flex items-baseline gap-2 px-2 py-1.5 text-sm">
              <span className="text-xs text-neutral-400 tabular-nums shrink-0">{m.meetingDate}</span>
              <a href={m.url} target="_blank" rel="noreferrer" className="truncate text-primary-600 hover:underline">{m.title}</a>
              <span className="ml-auto text-xs text-neutral-500 shrink-0">{m.proposals} proposal{m.proposals === 1 ? '' : 's'}</span>
            </li>
          ))}
        </ul>
      )}
      {sweep.pending > 0 && <Link to="/tasks" className="text-xs text-primary-600 hover:underline self-start">Review on the Tasks tab →</Link>}
    </Card>
  );
}

function JiraCard({ jira, reload }) {
  const st = jira.stored;
  return (
    <Card title="Jira sweep" right={<SweepButton url="/api/atlassian/sweep" onDone={reload} />}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Stat label="issues stored" value={fmt(st.total)} />
        <Stat label="matched to an account" value={fmt(st.mapped)} />
        <Stat label="no mapped subdomain" value={fmt(st.unmapped)} tone={st.unmapped ? 'text-amber-700' : undefined} />
        <Stat label="open" value={fmt(st.open)} />
        <Stat label="open, unassigned" value={fmt(st.unassignedOpen)} tone={st.unassignedOpen ? 'text-red-700' : undefined} />
      </div>
      <p className="text-xs text-neutral-500">
        {jira.site} · projects {jira.projects.join(', ')}. {jira.last?.at ? `Last run ${when(jira.last.at)}.` : 'Has not run since the server started (runs automatically every hour).'}
        {jira.running && ' Running now…'}
      </p>
      {jira.last?.error && <p className="text-xs text-red-700">{jira.last.error}</p>}
      {!!st.recent.length && (
        <ul className="divide-y divide-neutral-100 border border-neutral-100 rounded">
          {st.recent.map((i) => (
            <li key={i.key} className="flex items-baseline gap-2 px-2 py-1.5 text-sm">
              <a href={i.url} target="_blank" rel="noreferrer" className="font-medium text-primary-600 hover:underline shrink-0">{i.key}</a>
              <span className="truncate">{i.summary}</span>
              {!i.mapped && <span className="text-xs text-amber-700 shrink-0" title="No ALIS subdomain mapped to an account">unmapped</span>}
              <span className={`ml-auto shrink-0 text-xs px-1.5 py-0.5 rounded border ${statusTone(i.statusCategory)}`}>{i.status}</span>
            </li>
          ))}
        </ul>
      )}
      {!!st.unmappedHosts.length && (
        <div>
          <h3 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide mb-1">Subdomains to map to an account (adds them to the timeline)</h3>
          <div className="flex flex-wrap gap-1.5">
            {st.unmappedHosts.map((h) => (
              <span key={h.host} className="text-xs px-2 py-0.5 rounded-full bg-neutral-100 border border-neutral-200">{h.host} <span className="text-neutral-400">· {h.issues}</span></span>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function GmailCard({ gmail, reload }) {
  return (
    <Card title="Gmail sweep" right={<SweepButton url="/api/gmail/sweep" onDone={reload} />}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Stat label="threads stored" value={fmt(gmail.stored.threads)} />
        <Stat label="accounts with email" value={fmt(gmail.stored.accounts)} />
        <Stat label="waiting on me (2-45d)" value={fmt(gmail.stored.awaitingMyReply)} tone={gmail.stored.awaitingMyReply ? 'text-amber-700' : undefined} />
      </div>
      <p className="text-xs text-neutral-500">
        Metadata only: dates, direction and counts. {gmail.last?.at ? `Last run ${when(gmail.last.at)}: ${gmail.last.companies} accounts checked, ${gmail.last.threads} new or updated threads.` : 'Has not run since the server started (runs automatically every hour).'}
        {gmail.running && ' Running now…'}
      </p>
      {gmail.last?.error && <p className="text-xs text-red-700">{gmail.last.error}</p>}
    </Card>
  );
}

function GeminiCard({ ai }) {
  return (
    <Card title={`Gemini usage, last ${ai.windowDays} days`}>
      {!ai.byFeature.length ? <p className="text-sm text-neutral-500">No calls yet.</p> : (
        <table className="w-full text-sm">
          <thead className="text-xs text-neutral-500 uppercase tracking-wide">
            <tr><th className="text-left py-1">Feature</th><th className="text-right py-1">Calls</th><th className="text-right py-1">Failed</th><th className="text-right py-1">Tokens in</th><th className="text-right py-1">Tokens out</th><th className="text-right py-1">Avg ms</th></tr>
          </thead>
          <tbody>
            {ai.byFeature.map((f) => (
              <tr key={f.feature} className="border-t border-neutral-100">
                <td className="py-1.5">{f.feature}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(f.calls)}</td>
                <td className={`py-1.5 text-right tabular-nums ${f.failures ? 'text-red-700' : ''}`}>{fmt(f.failures)}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(f.prompt_tokens)}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(f.output_tokens)}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(f.avg_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {ai.lastError && <p className="text-xs text-red-700">Last failure ({ai.lastError.feature}, {when(ai.lastError.at)}): {ai.lastError.error}</p>}
    </Card>
  );
}

/** The Connections page body: sweeps and AI usage, with a button that opens the connection list side panel. */
export default function ConnectionsOverview({ onManage }) {
  const { data, error, reload } = useConnections();
  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!data) return <p className="text-sm text-neutral-500">Loading…</p>;
  const disconnected = data.connections.filter((c) => !c.connected && !c.planned);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Connections</h1>
          <p className="text-sm text-neutral-500">What the sweeps are finding and how the AI layer is being used.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {!!disconnected.length && <span className="text-xs text-amber-700">{disconnected.length} not connected: {disconnected.map((c) => c.key).join(', ')}</span>}
          <button type="button" className="btn btn-sm btn-secondary" onClick={onManage}>Manage connections</button>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <MeetingCard sweep={data.sweep} reload={reload} />
        <JiraCard jira={data.jira} reload={reload} />
        <GmailCard gmail={data.gmail} reload={reload} />
        <GeminiCard ai={data.ai} />
      </div>
    </div>
  );
}
