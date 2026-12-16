import { useMemo } from 'react';

// GitHub-style trailing-12-months calendar heatmap (same as the Account Health dashboard's,
// shared here for the Tasks tab). dateField picks which date on each item to count.
export const OPENED_COLOR_SCALE = ['#ebedf0', '#c6dcf5', '#8bbcec', '#4f92dd', '#2563eb'];
export const CLOSED_COLOR_SCALE = ['#ebedf0', '#c3ead9', '#87d6b3', '#4abf8c', '#10b981'];

const HEATMAP_WEEKS = 53;

/** count -> one of 5 shade levels, same idea as GitHub's contribution graph (0 = none, then roughly-even buckets up to the observed max). Same logic as EnhancementRequestsSection.jsx's own heatLevel — duplicated, not shared, matching this codebase's per-page convention for small visual helpers. */
function heatLevel(count, max) {
  if (!count) return 0;
  if (max <= 1) return count > 0 ? 4 : 0;
  const ratio = count / max;
  if (ratio > 0.75) return 4;
  if (ratio > 0.5) return 3;
  if (ratio > 0.25) return 2;
  return 1;
}

/**
 * Trailing-12-months, GitHub-style contribution heatmap — same cell/week
 * math as EnhancementRequestsSection.jsx's EnhancementCalendarHeatmap
 * (plain CSS grid, no calendar library in this codebase), generalized here
 * so `dateField`/`colorScale` are props instead of hardcoded to
 * `createdAt` + blue, since Ticket Activity needs two instances (opened
 * via createdAt, closed via closedAt) with visually distinct colors.
 */
export default function CalendarHeatmap({ items, dateField, colorScale, emptyLabel, noun = 'ticket' }) {
  const { cells, monthLabels } = useMemo(() => {
    const countByDate = {};
    for (const item of items) {
      const value = item[dateField];
      if (!value) continue;
      const day = value.slice(0, 10);
      countByDate[day] = (countByDate[day] || 0) + 1;
    }
    const max = Math.max(0, ...Object.values(countByDate));

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const end = new Date(today);
    end.setUTCDate(end.getUTCDate() + (6 - end.getUTCDay()));
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - (HEATMAP_WEEKS * 7 - 1));

    const days = [];
    const monthLabels = [];
    let lastMonth = null;
    for (let i = 0, d = new Date(start); d <= end; i++, d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      const count = countByDate[iso] || 0;
      const inFuture = d > today;
      days.push({ iso, count: inFuture ? null : count, level: inFuture ? null : heatLevel(count, max) });
      const week = Math.floor(i / 7);
      const month = d.getUTCMonth();
      if (d.getUTCDay() === 0 && month !== lastMonth) {
        monthLabels.push({ week, label: d.toLocaleDateString('en-US', { month: 'short' }) });
        lastMonth = month;
      }
    }
    return { cells: days, monthLabels };
  }, [items, dateField]);

  const hasAny = items.some((item) => item[dateField]);
  if (!hasAny) {
    return <p className="text-sm text-neutral-500 italic">{emptyLabel}</p>;
  }

  return (
    <div className="overflow-x-auto">
      {/* Fixed-width + mx-auto centers the grid within the card on wide
          viewports (it used to just hang on the left margin); the
          overflow-x-auto on the outer div still lets it scroll rather
          than get clipped on a viewport narrower than the grid itself. */}
      <div className="mx-auto" style={{ width: HEATMAP_WEEKS * 13 }}>
        <div style={{ position: 'relative', height: 14, marginBottom: 4 }}>
          {monthLabels.map(({ week, label }) => (
            <span key={`${week}-${label}`} className="text-xs text-neutral-400" style={{ position: 'absolute', left: week * 13 }}>{label}</span>
          ))}
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateRows: 'repeat(7, 11px)',
            gridAutoFlow: 'column',
            gridAutoColumns: '11px',
            gap: 2,
          }}
        >
          {cells.map((c) => (
            <div
              key={c.iso}
              title={c.count == null ? '' : `${c.iso}: ${c.count} ${noun}${c.count === 1 ? '' : 's'}`}
              style={{
                width: 11, height: 11, borderRadius: 2,
                background: c.level == null ? 'transparent' : colorScale[c.level],
              }}
            />
          ))}
        </div>
      </div>
      <div className="flex items-center justify-center gap-1 mt-2 text-xs text-neutral-400">
        <span>Fewer</span>
        {colorScale.map((color, i) => (
          <span key={`${color}-${i}`} style={{ width: 11, height: 11, borderRadius: 2, background: color, display: 'inline-block' }} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}
