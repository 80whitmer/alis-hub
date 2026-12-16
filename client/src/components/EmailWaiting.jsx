import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * Client email threads where the client wrote last and nobody has replied yet,
 * from the server's Gmail metadata sweep (dates and subjects only; no message
 * bodies).
 *  - "Close" hides a thread from this list. Local to the hub: Gmail is not
 *    changed, and a closed thread comes back by itself if a newer message arrives.
 *    Select several and close them at once; Undo is offered right after.
 *  - "Create task" makes a HubSpot follow-up task, only on click. The task
 *    title is generic and links the Gmail thread, so the subject never gets
 *    copied into HubSpot.
 *  - "Suggest with Gemini" sends subject lines + company names (never bodies)
 *    to Gemini, which marks the ones that look closeable, learning from what
 *    was closed and what became a task. It only preselects checkboxes; nothing
 *    closes until you click Close.
 */
function tomorrowAtNine() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

const keyOf = (t) => `${t.threadId}|${t.companyId}`;
const PAGE = 40;

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export default function EmailWaiting({ onCreated, onError }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState({}); // threadId -> 'saving' | 'done'
  const [selected, setSelected] = useState(() => new Set());
  const [suggest, setSuggest] = useState(null); // { map, note }
  const [asking, setAsking] = useState(false);
  const [closing, setClosing] = useState(false);
  const [undo, setUndo] = useState(null); // { threads: [{threadId, companyId}] }
  const [limit, setLimit] = useState(PAGE);

  const load = useCallback(async () => {
    try { const r = await fetch('/api/gmail/waiting'); if (r.ok) setData(await r.json()); } catch { /* optional panel */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  const threads = useMemo(() => data?.threads || [], [data]);

  async function createTask(t) {
    setBusy((b) => ({ ...b, [t.threadId]: 'saving' }));
    try {
      const body = await post('/api/tasks', { subject: `Reply to ${t.companyName} email`, body: `Client wrote ${t.daysWaiting} days ago. Gmail thread: ${t.url}`, dueAt: tomorrowAtNine(), priority: t.daysWaiting >= 7 ? 'HIGH' : 'NONE', companyId: t.companyId });
      onCreated(body);
      setBusy((b) => ({ ...b, [t.threadId]: 'done' }));
      post('/api/gmail/task-created', { threadId: t.threadId, companyId: t.companyId }).catch(() => {}); // learning signal; best effort
    } catch (e) {
      setBusy((b) => { const { [t.threadId]: _gone, ...rest } = b; return rest; });
      onError(e.message);
    }
  }

  async function closeThreads(list) {
    if (!list.length) return;
    setClosing(true);
    try {
      const keys = list.map((t) => ({ threadId: t.threadId, companyId: t.companyId }));
      await post('/api/gmail/close', { threads: keys });
      const gone = new Set(list.map(keyOf));
      setData((d) => ({ ...d, threads: d.threads.filter((t) => !gone.has(keyOf(t))) }));
      setSelected((s) => { const n = new Set(s); gone.forEach((k) => n.delete(k)); return n; });
      setUndo({ threads: keys, label: `Closed ${list.length} thread${list.length === 1 ? '' : 's'}` });
    } catch (e) { onError(e.message); } finally { setClosing(false); }
  }

  async function undoClose() {
    if (!undo) return;
    try { await post('/api/gmail/reopen', { threads: undo.threads }); setUndo(null); await load(); } catch (e) { onError(e.message); }
  }

  async function askGemini() {
    setAsking(true);
    try {
      const out = await post('/api/gmail/suggest-closes');
      const map = out.suggestions || {};
      const closeable = Object.entries(map).filter(([, v]) => v.action === 'close').map(([k]) => k);
      setSelected(new Set(closeable));
      setSuggest({ map, note: `Gemini checked ${out.analyzed}${out.truncated ? ' (the oldest 150)' : ''} using ${out.learnedFrom.closed} closed and ${out.learnedFrom.tasks} task examples. It ticked ${closeable.length} to close; untick any, then click Close selected.` });
    } catch (e) { onError(e.message); } finally { setAsking(false); }
  }

  if (!data) return null;
  const shown = threads.slice(0, limit);
  const selectedList = threads.filter((t) => selected.has(keyOf(t)));
  const toggle = (t) => setSelected((s) => { const n = new Set(s); n.has(keyOf(t)) ? n.delete(keyOf(t)) : n.add(keyOf(t)); return n; });

  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm">
      <div className={`px-3 py-2 ${open ? 'border-b border-neutral-200' : ''}`}>
        <button type="button" className="flex items-center gap-2 text-sm font-semibold text-neutral-700" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="text-xs text-neutral-400">{open ? '▼' : '▶'}</span>
          Client emails waiting on me <span className="text-neutral-400 font-normal">— {threads.length} thread{threads.length === 1 ? '' : 's'}, from Gmail dates only</span>
        </button>
      </div>
      {open && (
        <div className="p-3 space-y-3">
          {undo && (
            <div className="flex items-center gap-3 text-sm bg-green-50 border border-green-200 text-green-800 rounded px-3 py-1.5">
              <span>{undo.label}. Gmail itself is untouched; a new message from the client brings the thread back.</span>
              <button type="button" className="ml-auto btn-quiet" onClick={undoClose}>Undo</button>
              <button type="button" className="text-xs text-green-700 hover:underline" onClick={() => setUndo(null)}>Dismiss</button>
            </div>
          )}
          {!threads.length ? (
            <p className="text-sm text-neutral-500">Nothing waiting, or Gmail has not been swept yet (see Connections).</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-action" disabled={!selectedList.length || closing} onClick={() => closeThreads(selectedList)}>
                  {closing ? 'Closing…' : `Close selected${selectedList.length ? ` (${selectedList.length})` : ''}`}
                </button>
                <button type="button" className="btn-quiet" onClick={() => setSelected(new Set(shown.map(keyOf)))}>Select shown</button>
                <button type="button" className="btn-quiet" disabled={!selected.size} onClick={() => setSelected(new Set())}>Clear</button>
                <button type="button" className="btn-quiet ml-auto" disabled={asking} onClick={askGemini} title="Sends subject lines and company names (never email bodies) to Gemini">
                  {asking ? 'Asking Gemini…' : '✨ Suggest with Gemini'}
                </button>
              </div>
              {suggest && <p className="text-xs text-neutral-500">{suggest.note}</p>}
              <ul className="divide-y divide-neutral-100">
                {shown.map((t) => {
                  const k = keyOf(t);
                  const sg = suggest?.map[k];
                  return (
                    <li key={k} className="py-2 flex items-baseline gap-2 text-sm">
                      <input type="checkbox" className="shrink-0 self-center" checked={selected.has(k)} onChange={() => toggle(t)} aria-label={`Select ${t.companyName} thread`} />
                      <span className={`shrink-0 w-12 text-xs tabular-nums ${t.daysWaiting >= 7 ? 'text-red-700' : 'text-amber-700'}`}>{t.daysWaiting}d</span>
                      <span className="font-medium shrink-0">{t.companyName}</span>
                      <a href={t.url} target="_blank" rel="noreferrer" className="truncate text-primary-600 hover:underline">{t.subject || '(no subject)'}</a>
                      {sg && (
                        <span className={`shrink-0 text-xs px-1.5 py-0.5 rounded border ${sg.action === 'close' ? 'bg-green-50 border-green-300 text-green-700' : 'bg-amber-50 border-amber-300 text-amber-700'}`} title={sg.reason}>
                          ✨ {sg.action === 'close' ? 'close' : 'reply'}{sg.reason ? ` · ${sg.reason}` : ''}
                        </span>
                      )}
                      <span className="ml-auto shrink-0 flex gap-2">
                        <button type="button" className="btn-quiet" disabled={closing} onClick={() => closeThreads([t])}>Close</button>
                        <button type="button" className="btn-quiet" disabled={!!busy[t.threadId]} onClick={() => createTask(t)}>
                          {busy[t.threadId] === 'done' ? 'Task created' : busy[t.threadId] === 'saving' ? 'Creating…' : 'Create task'}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {threads.length > shown.length && (
                <button type="button" className="btn-quiet" onClick={() => setLimit((l) => l + PAGE)}>Show {Math.min(PAGE, threads.length - shown.length)} more ({threads.length - shown.length} hidden)</button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
