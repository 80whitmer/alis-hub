import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * AI triage of every open (non-enhancement) ticket across the portfolio.
 * Suggestions only: nothing changes in HubSpot until tickets are checked and
 * "Set priority in HubSpot" is confirmed — and then only hs_ticket_priority.
 * Category suggestions and next steps are advice, never written.
 */
const PRIORITY_STYLE = {
  HIGH: 'bg-red-50 text-red-700 border-red-200',
  MEDIUM: 'bg-amber-50 text-amber-700 border-amber-200',
  LOW: 'bg-neutral-50 text-neutral-600 border-neutral-200',
};
const PAGE = 100;

export default function PortfolioTriageSection({ onOpenAccount }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [checked, setChecked] = useState(() => new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account-health/ai-triage');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      setData(body); setBusy(!!body.running);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run() {
    setBusy(true); setError(''); setChecked(new Set());
    try {
      const res = await fetch('/api/account-health/ai-triage/run', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      setData(body);
      if (body.error) setError(body.error);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.results || []).filter((r) => (filter === 'ALL' || r.priority === filter)
      && (!needle || r.subject.toLowerCase().includes(needle) || r.company.toLowerCase().includes(needle)));
  }, [data, filter, search]);

  const counts = useMemo(() => {
    const c = { ALL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const r of data?.results || []) { c.ALL++; c[r.priority]++; }
    return c;
  }, [data]);

  const toggle = (id) => setChecked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selectable = (r) => !r.applied;
  const selectedRows = (data?.results || []).filter((r) => checked.has(r.id) && selectable(r));

  async function apply() {
    if (!selectedRows.length || applying) return;
    if (!window.confirm(`Set the priority on ${selectedRows.length} HubSpot ticket${selectedRows.length === 1 ? '' : 's'} to the AI's suggestion? Only the priority field is changed.`)) return;
    setApplying(true); setError('');
    try {
      const res = await fetch('/api/account-health/tickets/priority-batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: selectedRows.map((r) => ({ id: r.id, priority: r.priority })) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      const done = new Set(body.applied);
      setData((d) => ({ ...d, results: d.results.map((r) => (done.has(r.id) ? { ...r, applied: r.priority } : r)) }));
      setChecked(new Set(body.failed));
      if (body.failed.length) setError(`${body.applied.length} updated, ${body.failed.length} failed — the failed ones are still checked.`);
    } catch (e) { setError(e.message); } finally { setApplying(false); }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" className="btn-primary text-sm" disabled={busy} onClick={run}>
          {busy ? 'Triaging every open ticket (a few minutes)…' : data?.results ? 'Re-run triage' : 'Triage all open tickets'}
        </button>
        {data?.at && <span className="text-xs text-neutral-500">Last run {new Date(data.at).toLocaleString()} · {data.triaged} of {data.totalOpen} open tickets{data.omitted ? ` (${data.omitted} oldest-first omitted)` : ''}</span>}
      </div>
      <p className="text-xs text-neutral-400">
        Sends ticket titles, categories, stages, ages and next steps with each account&apos;s name, tier and health score — no contacts or notes. Enhancement requests are skipped. Suggestions only; priority is written to HubSpot just for the tickets you check.
      </p>
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
      {!data?.results && !busy && <p className="text-sm text-neutral-500 italic">No triage yet — run one to score every open ticket.</p>}

      {data?.results && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {['ALL', 'HIGH', 'MEDIUM', 'LOW'].map((p) => (
              <button key={p} type="button" onClick={() => { setFilter(p); setLimit(PAGE); }}
                className={`px-2.5 py-1 rounded-full border ${filter === p ? 'bg-primary-50 border-primary-300 text-primary-700' : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100'}`}>
                {p === 'ALL' ? 'All' : p[0] + p.slice(1).toLowerCase()} <span className="text-neutral-400">{counts[p]}</span>
              </button>
            ))}
            <input className="border border-neutral-300 rounded px-2 py-1 w-56" placeholder="Filter by account or ticket…" value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} />
            <button type="button" className="text-primary-600 hover:underline" onClick={() => setChecked(new Set(rows.filter(selectable).map((r) => r.id)))}>Check shown ({rows.filter(selectable).length})</button>
            <button type="button" className="text-neutral-500 hover:underline" onClick={() => setChecked(new Set())}>Clear</button>
            <button type="button" className="ml-auto btn-primary text-xs" disabled={!selectedRows.length || applying} onClick={apply}>
              {applying ? 'Updating…' : `Set priority in HubSpot (${selectedRows.length})`}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase text-neutral-500">
                  <th className="py-1 w-6" /><th className="py-1">Priority</th><th className="py-1">Account</th><th className="py-1">Ticket</th><th className="py-1 text-right">Age</th><th className="py-1 pl-3">Why / next step</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((r) => (
                  <tr key={r.id} className="border-t border-neutral-100 align-top">
                    <td className="py-1.5">{r.applied ? <span className="text-green-600" title="Priority set in HubSpot">&#10003;</span> : <input type="checkbox" checked={checked.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                    <td className="py-1.5 whitespace-nowrap">
                      <span className={`text-xs font-semibold px-1.5 py-0.5 rounded border ${PRIORITY_STYLE[r.priority]}`}>{r.priority}</span>
                      {r.needsEscalation && <span className="ml-1 text-xs px-1.5 py-0.5 rounded border border-red-300 bg-red-50 text-red-700">Escalate</span>}
                    </td>
                    <td className="py-1.5 pr-2">
                      {onOpenAccount ? <button type="button" className="text-cool-glacier hover:underline text-left" onClick={() => onOpenAccount(r.companyId)}>{r.company}</button> : r.company}
                      <div className="text-xs text-neutral-400">{r.health != null ? `health ${r.health}` : ''}{r.tier != null ? ` · tier ${r.tier}` : ''}</div>
                    </td>
                    <td className="py-1.5 pr-2 max-w-xs">
                      {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-cool-glacier hover:underline">{r.subject}</a> : r.subject}
                      <div className="text-xs text-neutral-400">{[r.category, r.stage].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="py-1.5 text-right text-neutral-500 whitespace-nowrap">{r.daysOpen != null ? `${r.daysOpen}d` : '—'}</td>
                    <td className="py-1.5 pl-3 text-xs text-neutral-600 max-w-md">
                      {r.reason}
                      <div className="text-neutral-500">&#8627; {r.nextStep}{r.suggestedCategory && <span className="text-amber-700"> · category may be &ldquo;{r.suggestedCategory}&rdquo;</span>}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > limit && <button type="button" className="text-xs text-primary-600 hover:underline" onClick={() => setLimit((l) => l + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)</button>}
          {rows.length === 0 && <p className="text-sm text-neutral-500">No tickets match.</p>}
        </>
      )}
    </div>
  );
}
