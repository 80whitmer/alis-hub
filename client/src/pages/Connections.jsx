import { useEffect, useState } from 'react';

/**
 * What the hub is connected to and what the AI layer has been doing.
 * Connecting opens the provider's own sign-in in a new tab (one-time).
 */
const fmt = (n) => Number(n || 0).toLocaleString();

export default function Connections() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/connections').then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
      setData(d);
    }).catch((e) => setError(e.message));
  }, []);

  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!data) return <p className="text-sm text-neutral-500">Loading…</p>;
  const { connections, sweep, jira, gmail, ai } = data;

  return (
    <div className="max-w-4xl">
      <h1 className="text-xl font-semibold mb-1">Connections</h1>
      <p className="text-sm text-neutral-500 mb-4">Systems the hub reads from. Everything here is read-only; nothing is written back without a click.</p>

      <div className="bg-white border border-neutral-200 rounded-lg divide-y divide-neutral-100 mb-6">
        {connections.map((c) => (
          <div key={c.key} className="flex items-center gap-3 px-4 py-3">
            <span className={`w-2.5 h-2.5 rounded-full ${c.connected ? 'bg-green-500' : c.planned ? 'bg-neutral-300' : 'bg-amber-500'}`} aria-hidden />
            <div className="min-w-0">
              <div className="text-sm font-medium">{c.label}</div>
              <div className="text-xs text-neutral-500">{c.detail}</div>
            </div>
            <span className="ml-auto text-xs text-neutral-500">{c.connected ? 'Connected' : c.planned ? 'Planned' : 'Not connected'}</span>
            {c.connectUrl && (
              <a href={c.connectUrl} target="_blank" rel="noreferrer" className="text-xs px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-100">
                {c.connected ? 'Reconnect' : 'Connect'}
              </a>
            )}
          </div>
        ))}
      </div>

      <h2 className="text-sm font-semibold mb-2">Meeting sweep</h2>
      <p className="text-sm text-neutral-600 mb-6">
        {sweep.last?.at ? `Last run ${new Date(sweep.last.at).toLocaleString()}: scanned ${sweep.last.scanned}, proposed ${sweep.last.added}.` : 'Has not run since the server started.'}
        {' '}{sweep.pending} meeting{sweep.pending === 1 ? '' : 's'} awaiting review on the Tasks tab.
        {sweep.last?.error && <span className="block text-red-700 mt-1">{sweep.last.error}</span>}
      </p>

      {gmail?.last?.at && (
        <>
          <h2 className="text-sm font-semibold mb-2">Gmail sweep</h2>
          <p className="text-sm text-neutral-600 mb-6">
            Last run {new Date(gmail.last.at).toLocaleString()}: {gmail.last.companies} accounts checked, {gmail.last.threads} new or updated threads, {gmail.last.skipped} unchanged.
            {gmail.last.error && <span className="block text-red-700 mt-1">{gmail.last.error}</span>}
          </p>
        </>
      )}

      {jira?.last?.at && (
        <>
          <h2 className="text-sm font-semibold mb-2">Jira sweep</h2>
          <p className="text-sm text-neutral-600 mb-6">
            Last run {new Date(jira.last.at).toLocaleString()}: {jira.last.scanned} issues, {jira.last.mapped} matched to an account, {jira.last.unmapped} without a mapped ALIS subdomain.
            {jira.last.error && <span className="block text-red-700 mt-1">{jira.last.error}</span>}
          </p>
        </>
      )}

      <h2 className="text-sm font-semibold mb-2">Gemini usage, last {ai.windowDays} days</h2>
      {!ai.byFeature.length ? <p className="text-sm text-neutral-500">No calls yet.</p> : (
        <table className="w-full text-sm bg-white border border-neutral-200 rounded-lg overflow-hidden">
          <thead className="text-xs text-neutral-500 uppercase tracking-wide bg-neutral-50">
            <tr><th className="text-left px-3 py-2">Feature</th><th className="text-right px-3 py-2">Calls</th><th className="text-right px-3 py-2">Failed</th><th className="text-right px-3 py-2">Tokens in</th><th className="text-right px-3 py-2">Tokens out</th><th className="text-right px-3 py-2">Avg ms</th></tr>
          </thead>
          <tbody>
            {ai.byFeature.map((f) => (
              <tr key={f.feature} className="border-t border-neutral-100">
                <td className="px-3 py-2">{f.feature}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmt(f.calls)}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${f.failures ? 'text-red-700' : ''}`}>{fmt(f.failures)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmt(f.prompt_tokens)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmt(f.output_tokens)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmt(f.avg_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {ai.lastError && <p className="text-xs text-red-700 mt-2">Last failure ({ai.lastError.feature}, {new Date(ai.lastError.at).toLocaleString()}): {ai.lastError.error}</p>}
    </div>
  );
}
