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
const RANK = { HIGH: 3, MEDIUM: 2, LOW: 1 };
// Sort accessors per column. Age is days open; a missing age sorts as the youngest.
const SORTS = {
  priority: (r) => RANK[r.priority] || 0,
  account: (r) => (r.company || '').toLowerCase(),
  ticket: (r) => (r.subject || '').toLowerCase(),
  age: (r) => (r.daysOpen == null ? -1 : r.daysOpen),
  why: (r) => (r.reason || '').toLowerCase(),
};
// First click puts the "most" first (oldest age, highest priority); text columns start A to Z.
const FIRST_DIR = { priority: 'desc', age: 'desc', account: 'asc', ticket: 'asc', why: 'asc' };

export default function PortfolioTriageSection({ onOpenAccount }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [checked, setChecked] = useState(() => new Set());
  const [closing, setClosing] = useState(false);
  const [undo, setUndo] = useState(null); // { items: [{id, previousStage}], label }
  const [asking, setAsking] = useState(false);
  const [suggest, setSuggest] = useState(null); // { map: id -> {decision, reason}, note }
  const [sort, setSort] = useState(null); // { key, dir } or null for the server's order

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
    const list = (data?.results || []).filter((r) => (filter === 'ALL' || r.priority === filter)
      && (!needle || r.subject.toLowerCase().includes(needle) || r.company.toLowerCase().includes(needle)));
    if (!sort) return list;
    const get = SORTS[sort.key];
    const sign = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = get(a); const y = get(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sign;
    });
  }, [data, filter, search, sort]);

  // Click a header: first click sorts that column, second reverses it, third returns to the default order.
  const clickSort = (key) => {
    setLimit(PAGE);
    setSort((s) => {
      if (!s || s.key !== key) return { key, dir: FIRST_DIR[key] };
      if (s.dir === FIRST_DIR[key]) return { key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
      return null;
    });
  };
  const Th = ({ k, className = 'py-1', children }) => (
    <th className={`${className} cursor-pointer select-none hover:text-neutral-800`} onClick={() => clickSort(k)}
      aria-sort={sort?.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} title="Click to sort">
      {children}<span className={sort?.key === k ? 'text-primary-600' : 'text-neutral-300'}> {sort?.key === k ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </th>
  );

  const counts = useMemo(() => {
    const c = { ALL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const r of data?.results || []) { c.ALL++; c[r.priority]++; }
    return c;
  }, [data]);

  const toggle = (id) => setChecked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selectable = (r) => !r.applied;
  const selectedRows = (data?.results || []).filter((r) => checked.has(r.id) && selectable(r));

  async function postJson(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Request failed (${res.status})`);
    return out;
  }

  // Close tickets in HubSpot (moves each to its pipeline's Closed stage). Undo restores the previous stage.
  async function closeTickets(list, { confirm = true } = {}) {
    if (!list.length || closing) return;
    if (confirm && !window.confirm(`Close ${list.length} HubSpot ticket${list.length === 1 ? '' : 's'}? Each moves to its pipeline's Closed stage; you can undo right after.`)) return;
    setClosing(true); setError('');
    try {
      const out = await postJson('/api/account-health/tickets/close-batch', { ids: list.map((r) => r.id) });
      const done = new Set(out.closed.map((c) => c.id));
      setData((d) => ({ ...d, results: d.results.filter((r) => !done.has(r.id)) }));
      setChecked((c) => { const n = new Set(c); done.forEach((id) => n.delete(id)); return n; });
      if (out.closed.length) setUndo({ items: out.closed.filter((c) => !c.already).map((c) => ({ id: c.id, previousStage: c.previousStage })), label: `Closed ${out.closed.length} ticket${out.closed.length === 1 ? '' : 's'} in HubSpot` });
      if (out.failed.length) setError(`${out.closed.length} closed, ${out.failed.length} failed — the failed ones are still listed.`);
    } catch (e) { setError(e.message); } finally { setClosing(false); }
  }

  async function undoClose() {
    if (!undo?.items.length) { setUndo(null); return; }
    try {
      await postJson('/api/account-health/tickets/reopen-batch', { items: undo.items });
      setUndo(null);
      await load(); // the reopened tickets are gone from the in-memory list; re-run triage to score them again
      setError('Reopened in HubSpot. Re-run triage to see them in this list again.');
    } catch (e) { setError(e.message); }
  }

  async function askGeminiToClose() {
    setAsking(true); setError('');
    try {
      const out = await postJson('/api/account-health/ai-triage/suggest-closes');
      const map = out.suggestions || {};
      const ids = Object.entries(map).filter(([, v]) => v.decision === 'close').map(([id]) => id);
      setChecked(new Set(ids));
      setSuggest({ map, note: `Gemini checked ${out.analyzed} tickets using ${out.learnedFrom} you closed before. It checked ${ids.length} to close; untick any, then click Close selected.${out.error ? ' ' + out.error : ''}` });
    } catch (e) { setError(e.message); } finally { setAsking(false); }
  }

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
      {undo && (
        <div className="flex items-center gap-3 text-sm bg-green-50 border border-green-200 text-green-800 rounded px-3 py-1.5">
          <span>{undo.label}.</span>
          {undo.items.length > 0 && <button type="button" className="ml-auto btn-quiet" onClick={undoClose}>Undo</button>}
          <button type="button" className={`${undo.items.length ? '' : 'ml-auto '}text-xs text-green-700 hover:underline`} onClick={() => setUndo(null)}>Dismiss</button>
        </div>
      )}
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
            <span className="ml-auto flex items-center gap-2">
              <button type="button" className="btn-quiet" disabled={asking} onClick={askGeminiToClose} title="Sends ticket titles, stages, ages and account names (no contacts or notes) to Gemini">
                {asking ? 'Asking Gemini…' : '✨ Suggest closes'}
              </button>
              <button type="button" className="btn-action" disabled={!selectedRows.length || closing} onClick={() => closeTickets(selectedRows)}>
                {closing ? 'Closing…' : `Close selected (${selectedRows.length})`}
              </button>
              <button type="button" className="btn-primary text-xs" disabled={!selectedRows.length || applying} onClick={apply}>
                {applying ? 'Updating…' : `Set priority (${selectedRows.length})`}
              </button>
            </span>
          </div>
          {suggest && <p className="text-xs text-neutral-500">{suggest.note}</p>}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase text-neutral-500">
                  <th className="py-1 w-6" /><Th k="priority">Priority</Th><Th k="account">Account</Th><Th k="ticket">Ticket</Th><Th k="age" className="py-1 text-right">Age</Th><Th k="why" className="py-1 pl-3">Why / next step</Th><th className="py-1" />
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
                      {suggest?.map[r.id] && (
                        <div className={`mt-1 inline-block px-1.5 py-0.5 rounded border ${suggest.map[r.id].decision === 'close' ? 'bg-green-50 border-green-300 text-green-700' : 'bg-neutral-50 border-neutral-200 text-neutral-500'}`}>
                          ✨ {suggest.map[r.id].decision === 'close' ? 'close' : 'keep'}{suggest.map[r.id].reason ? ` · ${suggest.map[r.id].reason}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 pl-2 text-right">
                      <button type="button" className="btn-quiet" disabled={closing} onClick={() => closeTickets([r], { confirm: false })}>Close</button>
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
