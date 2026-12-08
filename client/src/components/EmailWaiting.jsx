import { useCallback, useEffect, useState } from 'react';

/**
 * Client email threads where the client wrote last and nobody has replied yet,
 * from the server's Gmail metadata sweep (dates and subjects only; no message
 * bodies). "Create task" makes a HubSpot follow-up task on that account, only on
 * click. The task title is generic and links the Gmail thread, so the email's
 * subject line never gets copied into HubSpot.
 */
function tomorrowAtNine() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

export default function EmailWaiting({ onCreated, onError }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState({}); // threadId -> 'saving' | 'done'

  const load = useCallback(async () => {
    try { const r = await fetch('/api/gmail/waiting'); if (r.ok) setData(await r.json()); } catch { /* optional panel */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function createTask(t) {
    setBusy((b) => ({ ...b, [t.threadId]: 'saving' }));
    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: `Reply to ${t.companyName} email`, body: `Client wrote ${t.daysWaiting} days ago. Gmail thread: ${t.url}`, dueAt: tomorrowAtNine(), priority: t.daysWaiting >= 7 ? 'HIGH' : 'NONE', companyId: t.companyId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      onCreated(body);
      setBusy((b) => ({ ...b, [t.threadId]: 'done' }));
    } catch (e) {
      setBusy((b) => { const { [t.threadId]: _gone, ...rest } = b; return rest; });
      onError(e.message);
    }
  }

  if (!data) return null;
  const threads = data.threads || [];
  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm">
      <div className={`px-3 py-2 ${open ? 'border-b border-neutral-200' : ''}`}>
        <button type="button" className="flex items-center gap-2 text-sm font-semibold text-neutral-700" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="text-xs text-neutral-400">{open ? '▼' : '▶'}</span>
          Client emails waiting on me <span className="text-neutral-400 font-normal">— {threads.length} thread{threads.length === 1 ? '' : 's'}, from Gmail dates only</span>
        </button>
      </div>
      {open && (
        <div className="p-3">
          {!threads.length ? (
            <p className="text-sm text-neutral-500">Nothing waiting, or Gmail has not been swept yet (see Connections).</p>
          ) : (
            <ul className="divide-y divide-neutral-100">
              {threads.slice(0, 40).map((t) => (
                <li key={`${t.threadId}-${t.companyId}`} className="py-2 flex items-baseline gap-2 text-sm">
                  <span className={`shrink-0 w-12 text-xs tabular-nums ${t.daysWaiting >= 7 ? 'text-red-700' : 'text-amber-700'}`}>{t.daysWaiting}d</span>
                  <span className="font-medium shrink-0">{t.companyName}</span>
                  <a href={t.url} target="_blank" rel="noreferrer" className="truncate text-primary-600 hover:underline">{t.subject || '(no subject)'}</a>
                  <button type="button" className="ml-auto shrink-0 text-xs px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-100 disabled:opacity-50" disabled={!!busy[t.threadId]} onClick={() => createTask(t)}>
                    {busy[t.threadId] === 'done' ? 'Task created' : busy[t.threadId] === 'saving' ? 'Creating…' : 'Create task'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
