import { useEffect, useMemo, useState } from 'react';
import { TrendChart, count } from './TierKpiSection';

/**
 * Open / overdue / closed-task reporting, shared by the Tasks tab and the
 * Account Health dashboard. Backed by GET /api/tasks/history — one point per
 * metric per day, captured whenever the task list is loaded or the Account
 * Health dashboard is refreshed (see hubspotTasks.js's recordTaskSnapshot).
 * "Closed" is a rolling 7-day count, not a cumulative total.
 */
const SERIES = [
  { key: 'tasksOpen', label: 'Open', color: '#2563eb' },
  { key: 'tasksOverdue', label: 'Overdue', color: '#dc2626' },
  { key: 'tasksClosedLast7d', label: 'Closed (last 7 days)', color: '#16a34a' },
];

export function useTasksHistory() {
  const [state, setState] = useState({ history: null, error: '' });
  useEffect(() => {
    let cancelled = false;
    fetch('/api/tasks/history')
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
        if (!cancelled) setState({ history: body.history || {}, error: '' });
      })
      .catch((err) => !cancelled && setState({ history: null, error: err.message }));
    return () => { cancelled = true; };
  }, []);
  return state;
}

export default function TasksReport() {
  const { history, error } = useTasksHistory();

  const rows = useMemo(() => {
    if (!history) return [];
    const byDate = new Map();
    for (const s of SERIES) {
      for (const p of history[s.key] || []) {
        if (!byDate.has(p.recorded_date)) byDate.set(p.recorded_date, { date: p.recorded_date });
        byDate.get(p.recorded_date)[s.label] = p.value;
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [history]);

  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!history) return <p className="text-sm text-neutral-400">Loading task history…</p>;

  const latest = rows[rows.length - 1];
  return (
    <div className="space-y-4">
      {latest && (
        <div className="flex flex-wrap gap-3">
          {SERIES.map((s) => (
            <div key={s.key} className="border border-neutral-200 rounded px-3 py-2 min-w-[140px]">
              <div className="text-xs text-neutral-500">{s.label}</div>
              <div className="text-xl font-semibold" style={{ color: s.color }}>{latest[s.label] != null ? count(latest[s.label]) : '—'}</div>
            </div>
          ))}
          <div className="self-end text-xs text-neutral-400">as of {latest.date}</div>
        </div>
      )}
      <TrendChart rows={rows} keys={SERIES.map((s) => s.label)} colorFor={(k) => SERIES.find((s) => s.label === k).color} formatValue={count} />
    </div>
  );
}
