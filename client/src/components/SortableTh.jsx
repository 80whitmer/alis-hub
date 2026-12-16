import { useCallback, useMemo, useState } from 'react';

/**
 * Click-to-sort column headers for any table.
 *
 *   const { sorted, th } = useTableSort(rows, {
 *     name:  (r) => r.name,                      // accessor per column key
 *     age:   { get: (r) => r.days, first: 'desc' }, // first = direction of the first click
 *   });
 *   <thead><tr>{th('name', 'Company')}{th('age', 'Age', { className: 'text-right' })}</tr></thead>
 *   <tbody>{sorted.map(...)}</tbody>
 *
 * First click sorts a column (numbers biggest first, text A to Z); a second
 * click reverses it; a third returns to the original order. Missing values
 * always sink to the bottom. Strings compare case-insensitively with numeric
 * awareness, so "Tier 2" sorts before "Tier 10".
 */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(x, y) {
  const xn = x == null || x === '' || Number.isNaN(x);
  const yn = y == null || y === '' || Number.isNaN(y);
  if (xn || yn) return xn === yn ? 0 : xn ? 1 : -1; // nulls last, handled outside the direction flip
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  return collator.compare(String(x), String(y));
}

export function useTableSort(rows, columns) {
  const [sort, setSort] = useState(null); // { key, dir } | null

  const spec = useCallback((key) => {
    const c = columns[key];
    const get = typeof c === 'function' ? c : c.get;
    const first = (typeof c === 'function' ? null : c.first) || null;
    return { get, first };
  }, [columns]);

  const sorted = useMemo(() => {
    if (!sort || !columns[sort.key]) return rows;
    const { get } = spec(sort.key);
    const sign = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = get(a); const y = get(b);
      const xn = x == null || x === '' || Number.isNaN(x);
      const yn = y == null || y === '' || Number.isNaN(y);
      if (xn || yn) return xn === yn ? 0 : xn ? 1 : -1;
      return compare(x, y) * sign;
    });
  }, [rows, sort, columns, spec]);

  const click = (key, sample) => setSort((s) => {
    const { first } = spec(key);
    const firstDir = first || (typeof sample === 'number' ? 'desc' : 'asc');
    if (!s || s.key !== key) return { key, dir: firstDir };
    if (s.dir === firstDir) return { key, dir: firstDir === 'asc' ? 'desc' : 'asc' };
    return null;
  });

  const th = (key, label, { className = '', title } = {}) => {
    const active = sort?.key === key;
    const sample = rows.length ? spec(key).get(rows.find((r) => spec(key).get(r) != null) ?? rows[0]) : undefined;
    return (
      <th key={key} className={`${className} cursor-pointer select-none hover:text-neutral-800`} onClick={() => click(key, sample)}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} title={title || 'Click to sort'}>
        {label}<span className={active ? 'text-primary-600' : 'text-neutral-300'}> {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
      </th>
    );
  };

  return { sorted, th, sort };
}
