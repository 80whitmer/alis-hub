import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Tasks — fast-capture view of my HubSpot tasks. Open tasks on companies I'm
 * account manager for (plus tasks I own), bucketed Overdue / Today / This
 * week / Later. Tasks are tactical next steps; tickets still carry project
 * work. Everything here reads/writes the real HubSpot task record.
 */

// ── date helpers (all local time) ────────────────────────────────────────
const DAY = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayDiff = (d, from = new Date()) => Math.round((startOfDay(d) - startOfDay(from)) / DAY);
const atNine = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0);
const toInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromInput = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

const QUICK_DUES = [
  { label: 'Today', days: 0 },
  { label: '1 day', days: 1 },
  { label: '3 days', days: 3 },
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
];

// ── one-line capture parser ──────────────────────────────────────────────
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_LONG = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Pulls a due date out of free text. Returns { date, text } (text = the matched phrase) or null. */
function parseDue(text, today = new Date()) {
  const t = text.toLowerCase();
  let m;
  if ((m = t.match(/\b(today|tod)\b/))) return { date: startOfDay(today), text: m[0] };
  if ((m = t.match(/\b(tomorrow|tmrw|tmr|tom)\b/))) return { date: addDays(today, 1), text: m[0] };
  if ((m = t.match(/\bnext week\b/))) return { date: addDays(today, 7), text: m[0] };
  if ((m = t.match(/\b(?:in\s+)?(\d{1,2})\s*(d|days?|w|wks?|weeks?)\b/))) {
    const n = Number(m[1]);
    return { date: addDays(today, m[2].startsWith('w') ? n * 7 : n), text: m[0] };
  }
  if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})\b/))) {
    let d = new Date(today.getFullYear(), Number(m[1]) - 1, Number(m[2]));
    if (dayDiff(d, today) < 0) d = new Date(today.getFullYear() + 1, Number(m[1]) - 1, Number(m[2]));
    return { date: d, text: m[0] };
  }
  const wd = new RegExp(`\\b(?:next\\s+|this\\s+)?(${WEEKDAY_LONG.join('|')}|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\\b`);
  if ((m = t.match(wd))) {
    const idx = WEEKDAYS.indexOf(m[1].slice(0, 3));
    let ahead = (idx - today.getDay() + 7) % 7;
    if (ahead === 0) ahead = 7;
    return { date: addDays(today, ahead), text: m[0] };
  }
  return null;
}

const STOP_WORDS = new Set(['senior', 'living', 'home', 'office', 'communities', 'community', 'the', 'of', 'and', 'inc', 'llc', 'group', 'management', 'at']);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const nameKey = (name) => norm(name).split(' ').filter((w) => w && !STOP_WORDS.has(w)).join(' ');

/** Ranks my companies against the typed text; Home Offices win ties. */
function matchCompanies(text, companies) {
  const t = ` ${norm(text)} `;
  const words = new Set(norm(text).split(' '));
  const scored = [];
  for (const c of companies) {
    const key = nameKey(c.name);
    if (key.length < 3) continue;
    let score = 0;
    if (t.includes(` ${key} `)) score = 3;
    else {
      const first = key.split(' ')[0];
      if (first.length >= 4 && words.has(first)) score = 2;
    }
    if (score) scored.push({ c, score: score + (c.isHomeOffice ? 0.5 : 0) });
  }
  scored.sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  return scored.map((s) => s.c);
}

function cleanTitle(text, dueText) {
  let t = text;
  if (dueText) t = t.replace(new RegExp(`\\b${dueText.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\b`, 'i'), '');
  t = t.replace(/(^|\s)!+(?=\s|$)/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

function htmlToText(html) {
  if (!html) return '';
  if (!/[<&]/.test(html)) return html;
  const withBreaks = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '\n');
  const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

async function api(path, options) {
  const res = await fetch(`/api/tasks${path}`, options && { ...options, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ── company picker ───────────────────────────────────────────────────────
function CompanyPicker({ companies, candidates, value, onChange }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const list = useMemo(() => {
    const needle = norm(q);
    if (!needle) return candidates.length ? candidates.slice(0, 8) : companies.filter((c) => c.isHomeOffice).slice(0, 8);
    return companies.filter((c) => norm(c.name).includes(needle)).slice(0, 12);
  }, [q, candidates, companies]);

  const selected = companies.find((c) => c.id === value);
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)}
        className={`text-xs px-2 py-1 rounded border ${selected ? 'bg-primary-50 border-primary-300 text-primary-700' : 'bg-white border-neutral-300 text-neutral-500'}`}>
        {selected ? selected.name : 'No company'} <span className="text-neutral-400">&#9662;</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-80 bg-white border border-neutral-300 rounded shadow-lg p-2">
          <input autoFocus className="w-full border border-neutral-300 rounded px-2 py-1 text-sm mb-1" placeholder="Search my companies…"
            value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-64 overflow-auto">
            <button type="button" className="block w-full text-left text-xs px-2 py-1 hover:bg-neutral-100 text-neutral-500"
              onClick={() => { onChange(null); setOpen(false); }}>No company (personal to-do)</button>
            {list.map((c) => (
              <button type="button" key={c.id} className="block w-full text-left text-sm px-2 py-1 hover:bg-neutral-100"
                onClick={() => { onChange(c.id); setOpen(false); setQ(''); }}>
                {c.name}
                <span className="text-xs text-neutral-400 ml-1">{c.isHomeOffice ? 'Home Office' : (c.parentName ? `· ${c.parentName}` : '')}</span>
              </button>
            ))}
            {list.length === 0 && <div className="text-xs text-neutral-400 px-2 py-1">No match</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// ── capture bar ──────────────────────────────────────────────────────────
function CaptureBar({ companies, onCreated }) {
  const [text, setText] = useState('');
  const [companyOverride, setCompanyOverride] = useState(undefined); // undefined = follow the parser
  const [dueOverride, setDueOverride] = useState(null);
  const [high, setHigh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  const due = useMemo(() => parseDue(text), [text]);
  const candidates = useMemo(() => matchCompanies(text, companies), [text, companies]);
  const parsedCompany = candidates[0] || null;
  const companyId = companyOverride !== undefined ? companyOverride : (parsedCompany?.id ?? null);
  const dueDate = dueOverride || due?.date || startOfDay(new Date());
  const bangHigh = /(^|\s)!+(?=\s|$)/.test(text);
  const isHigh = high || bangHigh;
  const title = cleanTitle(text, dueOverride ? null : due?.text);
  // A Home Office plus its own communities isn't ambiguous (the Home Office
  // wins by default) — only warn when several unrelated accounts match.
  const roots = candidates.filter((c) => c.isHomeOffice || !candidates.some((o) => o.name === c.parentName));
  const ambiguous = companyOverride === undefined && roots.length > 1;

  async function save() {
    if (!title || busy) return;
    setBusy(true); setError('');
    try {
      const task = await api('', { method: 'POST', body: { subject: title, dueAt: atNine(dueDate).toISOString(), priority: isHigh ? 'HIGH' : 'NONE', companyId } });
      onCreated(task);
      setText(''); setCompanyOverride(undefined); setDueOverride(null); setHigh(false);
      inputRef.current?.focus();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm p-4 space-y-3">
      <div className="flex gap-2">
        <input ref={inputRef} autoFocus
          className="flex-1 border border-neutral-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-500"
          placeholder='Capture a next step — e.g. "Oakwood call re renewal fri !"'
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        <button type="button" className="btn-primary" disabled={!title || busy} onClick={save}>{busy ? 'Saving…' : 'Add task'}</button>
      </div>
      {text.trim() && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <CompanyPicker companies={companies} candidates={candidates} value={companyId} onChange={setCompanyOverride} />
          {ambiguous && <span className="text-amber-700">{roots.length} accounts match — check the pick</span>}
          <span className="text-neutral-300">|</span>
          <span className="text-neutral-500">Due <strong className="text-neutral-800">{fmtDay(dueDate)}</strong></span>
          {QUICK_DUES.map((q) => (
            <button type="button" key={q.label}
              className={`px-2 py-0.5 rounded border ${dayDiff(dueDate) === q.days ? 'bg-primary-50 border-primary-300 text-primary-700' : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100'}`}
              onClick={() => setDueOverride(addDays(new Date(), q.days))}>{q.label}</button>
          ))}
          <input type="date" className="border border-neutral-300 rounded px-1 py-0.5" value={toInput(dueDate)}
            onChange={(e) => e.target.value && setDueOverride(fromInput(e.target.value))} />
          <span className="text-neutral-300">|</span>
          <button type="button" onClick={() => setHigh(!high)}
            className={`px-2 py-0.5 rounded border ${isHigh ? 'bg-red-50 border-red-300 text-red-700' : 'border-neutral-300 text-neutral-500 hover:bg-neutral-100'}`}>
            {isHigh ? '! High priority' : '! Priority'}
          </button>
        </div>
      )}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
    </div>
  );
}

// ── one task row ─────────────────────────────────────────────────────────
function TaskRow({ task, onChange, onError }) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(task.subject);
  const bodyText = useMemo(() => htmlToText(task.body), [task.body]);
  const [body, setBody] = useState(bodyText);
  const [dueStr, setDueStr] = useState(task.dueAt ? toInput(new Date(task.dueAt)) : '');
  const [high, setHigh] = useState(task.priority === 'HIGH');
  const due = task.dueAt ? new Date(task.dueAt) : null;
  const diff = due ? dayDiff(due) : null;

  async function patch(fields, optimistic) {
    const prev = task;
    onChange({ ...task, ...optimistic });
    try { await api(`/${task.id}`, { method: 'PATCH', body: fields }); }
    catch (e) { onChange(prev); onError(e.message); }
  }

  const reschedule = (days) => {
    const base = due || new Date();
    const next = new Date(addDays(new Date(), days).setHours(base.getHours(), base.getMinutes(), 0, 0));
    patch({ dueAt: next.toISOString() }, { dueAt: next.toISOString() });
  };

  async function saveEdit() {
    const fields = {};
    const opt = {};
    if (subject.trim() && subject.trim() !== task.subject) { fields.subject = subject.trim(); opt.subject = subject.trim(); }
    if (body !== bodyText) { fields.body = body; opt.body = body; }
    const curDue = task.dueAt ? toInput(new Date(task.dueAt)) : '';
    if (dueStr && dueStr !== curDue) {
      const base = due || atNine(new Date());
      const d = fromInput(dueStr); d.setHours(base.getHours(), base.getMinutes(), 0, 0);
      fields.dueAt = d.toISOString(); opt.dueAt = fields.dueAt;
    }
    if (high !== (task.priority === 'HIGH')) { fields.priority = high ? 'HIGH' : 'NONE'; opt.priority = fields.priority; }
    setEditing(false);
    if (Object.keys(fields).length) await patch(fields, opt);
  }

  const dueLabel = !due ? 'No date' : diff < 0 ? `${-diff}d overdue` : diff === 0 ? 'Today' : fmtDay(due);
  const dueColor = !due ? 'text-neutral-400' : diff < 0 ? 'text-red-600 font-medium' : diff === 0 ? 'text-amber-700 font-medium' : 'text-neutral-500';

  return (
    <li className="px-3 py-2 border-b border-neutral-100 last:border-0 group">
      <div className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 h-4 w-4 cursor-pointer" title="Mark complete"
          onChange={() => patch({ status: 'COMPLETED' }, { status: 'COMPLETED' })} />
        <div className="flex-1 min-w-0">
          <button type="button" className="text-left text-sm text-neutral-900 hover:text-primary-600" onClick={() => setEditing(!editing)}>
            {task.priority === 'HIGH' && <span className="text-red-600 font-bold mr-1">!</span>}
            {task.subject}
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs mt-0.5">
            {task.companies.length > 0
              ? task.companies.slice(0, 2).map((c) => <span key={c.id} className="text-primary-700">{c.name}</span>)
              : <span className="text-neutral-400">No company</span>}
            {task.companies.length > 2 && <span className="text-neutral-400">+{task.companies.length - 2}</span>}
            {task.ownerName !== 'Me' && <span className="px-1.5 rounded bg-neutral-100 text-neutral-600">{task.ownerName}</span>}
            {bodyText && !editing && <span className="text-neutral-400 truncate max-w-xs">&ndash; {bodyText.split('\n')[0]}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="opacity-0 group-hover:opacity-100 transition-opacity flex gap-1">
            {[['+1d', 1], ['+3d', 3], ['+1w', 7]].map(([l, d]) => (
              <button type="button" key={l} className="text-[11px] px-1.5 py-0.5 rounded border border-neutral-300 text-neutral-600 hover:bg-neutral-100"
                title={`Reschedule to ${l.slice(1)} from today`} onClick={() => reschedule(d)}>{l}</button>
            ))}
          </span>
          <span className={`text-xs w-24 text-right ${dueColor}`}>{dueLabel}</span>
          {task.url && <a href={task.url} target="_blank" rel="noreferrer" className="text-neutral-400 hover:text-primary-600 text-xs" title="Open in HubSpot">&#8599;</a>}
        </div>
      </div>
      {editing && (
        <div className="mt-2 ml-7 space-y-2">
          <input className="w-full border border-neutral-300 rounded px-2 py-1 text-sm" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <textarea className="w-full border border-neutral-300 rounded px-2 py-1 text-sm h-20" placeholder="Notes / next step detail" value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="flex items-center gap-3 text-xs">
            <label className="flex items-center gap-1">Due <input type="date" className="border border-neutral-300 rounded px-1 py-0.5" value={dueStr} onChange={(e) => setDueStr(e.target.value)} /></label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={high} onChange={(e) => setHigh(e.target.checked)} /> High priority</label>
            <span className="ml-auto flex gap-2">
              <button type="button" className="px-2 py-1 text-neutral-600 hover:underline" onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" className="btn-primary text-xs" onClick={saveEdit}>Save to HubSpot</button>
            </span>
          </div>
        </div>
      )}
    </li>
  );
}

// ── page ─────────────────────────────────────────────────────────────────
const BUCKETS = [
  { key: 'overdue', label: 'Overdue', color: 'text-red-700' },
  { key: 'today', label: 'Today', color: 'text-amber-700' },
  { key: 'week', label: 'This week', color: 'text-primary-700' },
  { key: 'later', label: 'Later', color: 'text-neutral-600' },
  { key: 'none', label: 'No date', color: 'text-neutral-500' },
];

function bucketOf(t) {
  if (!t.dueAt) return 'none';
  const d = dayDiff(new Date(t.dueAt));
  return d < 0 ? 'overdue' : d === 0 ? 'today' : d <= 7 ? 'week' : 'later';
}

export default function Tasks() {
  const [tasks, setTasks] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mineOnly, setMineOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState({});
  const BUCKET_CAP = 25;
  const recentRef = useRef([]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [t, c] = await Promise.all([api(''), api('/companies')]);
      // HubSpot's search index lags a few seconds behind a create, so a
      // Refresh right after capturing would otherwise drop the new task.
      const cutoff = Date.now() - 2 * 60 * 1000;
      const seen = new Set(t.tasks.map((x) => x.id));
      const fresh = recentRef.current.filter((x) => x.at > cutoff && !seen.has(x.task.id)).map((x) => x.task);
      recentRef.current = recentRef.current.filter((x) => x.at > cutoff);
      setTasks([...fresh, ...t.tasks]); setCompanies(c.companies);
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const replaceTask = (t) => setTasks((prev) => prev.map((p) => (p.id === t.id ? t : p)));

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tasks.filter((t) => t.status !== 'COMPLETED')
      .filter((t) => !mineOnly || t.ownerName === 'Me')
      .filter((t) => !needle || t.subject.toLowerCase().includes(needle) || t.companies.some((c) => c.name.toLowerCase().includes(needle)));
  }, [tasks, mineOnly, search]);

  const grouped = useMemo(() => {
    const g = Object.fromEntries(BUCKETS.map((b) => [b.key, []]));
    for (const t of visible) g[bucketOf(t)].push(t);
    // Overdue reads nearest-first: the 2-day-old task matters more than the 2-year-old one.
    g.overdue.sort((a, b) => b.dueAt.localeCompare(a.dueAt));
    return g;
  }, [visible]);

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">Tasks</h1>
          <p className="text-sm text-neutral-600 mt-1">
            Open HubSpot tasks on my accounts. Everything here saves straight to the HubSpot task — tickets still carry the project work.
          </p>
        </div>
        <button type="button" className="text-sm text-primary-600 hover:underline" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>

      <CaptureBar companies={companies} onCreated={(t) => { recentRef.current.push({ at: Date.now(), task: t }); setTasks((prev) => [t, ...prev]); }} />

      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3">{error}</div>}

      <div className="flex items-center gap-4 text-sm">
        <input className="border border-neutral-300 rounded px-2 py-1 w-64" placeholder="Filter by task or company…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="flex items-center gap-1 text-neutral-600"><input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Assigned to me only</label>
        <span className="ml-auto text-neutral-500">{visible.length} open</span>
      </div>

      {loading && tasks.length === 0 && <div className="text-sm text-neutral-500">Pulling tasks from HubSpot (about 5 seconds)…</div>}

      {BUCKETS.map((b) => grouped[b.key].length > 0 && (
        <section key={b.key} className="bg-white border border-neutral-200 rounded-lg shadow-sm">
          <h2 className={`px-3 py-2 text-sm font-semibold border-b border-neutral-200 ${b.color}`}>{b.label} <span className="text-neutral-400 font-normal">({grouped[b.key].length})</span></h2>
          <ul>
            {(showAll[b.key] ? grouped[b.key] : grouped[b.key].slice(0, BUCKET_CAP)).map((t) => <TaskRow key={t.id} task={t} onChange={replaceTask} onError={setError} />)}
          </ul>
          {grouped[b.key].length > BUCKET_CAP && (
            <button type="button" className="w-full text-xs text-primary-600 py-2 border-t border-neutral-100 hover:bg-neutral-50"
              onClick={() => setShowAll({ ...showAll, [b.key]: !showAll[b.key] })}>
              {showAll[b.key] ? `Show first ${BUCKET_CAP} only` : `Show all ${grouped[b.key].length}`}
            </button>
          )}
        </section>
      ))}

      {!loading && visible.length === 0 && !error && <div className="text-sm text-neutral-500">No open tasks. Add one above.</div>}
    </div>
  );
}
