import { useEffect, useMemo, useState } from 'react';
import { TrendChart, count } from './TierKpiSection';
import CalendarHeatmap, { OPENED_COLOR_SCALE, CLOSED_COLOR_SCALE } from './CalendarHeatmap';
import { CartesianGrid, Legend, Line, LineChart, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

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

/** One point per month (trailing 12): open backlog at month-end, tasks opened that month, tasks closed that month. */
function monthlySeries(items) {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (11 - i), 1));
    const last = i === 11;
    const end = last ? now : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0, 23, 59, 59, 999));
    const row = { label: start.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }), open: 0, opened: 0, closed: 0 };
    for (const t of items) {
      const c = t.createdAt ? new Date(t.createdAt) : null;
      const x = t.closedAt ? new Date(t.closedAt) : null;
      if (c && c <= end && (!x || x > end)) row.open += 1;
      if (c && c >= start && c <= end) row.opened += 1;
      if (x && x >= start && x <= end) row.closed += 1;
    }
    return row;
  });
}

const VOLUME_LINES = [
  { key: 'open', label: 'Open (at month end)', color: '#2563eb', labelPos: 'top' },
  { key: 'opened', label: 'Opened that month', color: '#f59e0b', labelPos: 'top' },
  { key: 'closed', label: 'Closed that month', color: '#10b981', labelPos: 'bottom' },
];

/** Task volume line chart (same idea as Account Health's Ticket Activity): open backlog by default, with Opened / Closed toggles. */
function TaskActivity() {
  const [state, setState] = useState({ items: null, error: '' });
  useEffect(() => {
    let cancelled = false;
    fetch('/api/tasks/activity')
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
        if (!cancelled) setState({ items: body.items || [], error: '' });
      })
      .catch((err) => !cancelled && setState({ items: null, error: err.message }));
    return () => { cancelled = true; };
  }, []);
  if (state.error) return <p className="text-sm text-red-700">Task activity: {state.error}</p>;
  if (!state.items) return <p className="text-sm text-neutral-400">Loading task activity…</p>;
  return (
    <div className="space-y-6">
      <TaskVolumeChart items={state.items} />
      <div>
        <h3 className="text-sm font-medium text-neutral-700 mb-2">Opened <span className="font-normal text-neutral-400">(tasks created per day)</span></h3>
        <CalendarHeatmap items={state.items} dateField="createdAt" colorScale={OPENED_COLOR_SCALE} noun="task" emptyLabel="No tasks created in the last 12 months." />
      </div>
      <div>
        <h3 className="text-sm font-medium text-neutral-700 mb-2">Closed <span className="font-normal text-neutral-400">(tasks completed per day)</span></h3>
        <CalendarHeatmap items={state.items} dateField="closedAt" colorScale={CLOSED_COLOR_SCALE} noun="task" emptyLabel="No completed tasks in the last 12 months." />
      </div>
    </div>
  );
}

function TaskVolumeChart({ items }) {
  const [shown, setShown] = useState({ open: true, opened: false, closed: false });
  const data = useMemo(() => monthlySeries(items), [items]);
  const lines = VOLUME_LINES.filter((l) => shown[l.key]);
  return (
    <div>
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <h3 className="text-sm font-medium text-neutral-700">Task volume <span className="font-normal text-neutral-400">(trailing 12 months)</span></h3>
        <div className="flex gap-2">
          {VOLUME_LINES.map((l) => (
            <button key={l.key} type="button" onClick={() => setShown((v) => ({ ...v, [l.key]: !v[l.key] }))}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${shown[l.key] ? 'text-white' : 'bg-white text-neutral-600 border-neutral-200 hover:border-neutral-300'}`}
              style={shown[l.key] ? { background: l.color, borderColor: l.color } : undefined}>
              {shown[l.key] ? '✓ ' : ''}{l.label}
            </button>
          ))}
        </div>
      </div>
      {!lines.length ? <p className="text-sm text-neutral-500 italic">Pick at least one series.</p> : (
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={data} margin={{ top: 24, right: 16, left: 8, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
            <Tooltip />
            {lines.length > 1 && <Legend />}
            {lines.map((l) => (
              <Line key={l.key} type="monotone" dataKey={l.key} name={l.label} stroke={l.color} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false}>
                <LabelList dataKey={l.key} position={l.labelPos} style={{ fontSize: 11, fontWeight: 600, fill: '#1e293b' }} />
              </Line>
            ))}
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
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
      <TaskActivity />
      <TrendChart rows={rows} keys={SERIES.map((s) => s.label)} colorFor={(k) => SERIES.find((s) => s.label === k).color} formatValue={count} />
    </div>
  );
}
