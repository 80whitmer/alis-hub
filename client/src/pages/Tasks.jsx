import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import EmailWaiting from '../components/EmailWaiting';
import TasksReport from '../components/TasksReport';
import BackToTopButton from '../components/BackToTopButton';
import FloatingSectionNav from '../components/FloatingSectionNav';
import InfoTip, { Code, TipP } from '../components/InfoTip';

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

// ── task notes: stored in HubSpot as HTML, edited in a tiny rich-text box ──
const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BLOCKS = new Set(['DIV', 'P', 'LI', 'UL', 'OL']);
const isUrl = (u) => /^https?:\/\/\S+$/.test(u);

// Reduce any HTML (HubSpot's, or the editor's) to text + <br> + <a href>. Plain text passes through.
function cleanNotesHtml(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(/[<&]/.test(html) ? html : escHtml(html).replace(/\r?\n/g, '<br>'), 'text/html');
  let out = '';
  const brEnd = () => out === '' || out.endsWith('<br>');
  const walk = (n) => {
    if (n.nodeType === 3) { out += escHtml(n.nodeValue.replace(/\u00a0/g, ' ')); return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (tag === 'BR') { out += '<br>'; return; }
    if (tag === 'A' && isUrl(n.getAttribute('href') || '')) {
      out += `<a href="${escHtml(n.getAttribute('href'))}">`;
      n.childNodes.forEach(walk);
      out += '</a>';
      return;
    }
    const block = BLOCKS.has(tag);
    if (block && !brEnd()) out += '<br>';
    n.childNodes.forEach(walk);
    if (block && !brEnd()) out += '<br>';
  };
  doc.body.childNodes.forEach(walk);
  return out.replace(/(<br>){3,}/g, '<br><br>').replace(/^(<br>)+|(<br>)+$/g, '');
}

// What we send to HubSpot: plain text if there are no links, otherwise the cleaned HTML.
const notesForHubspot = (clean) => (clean.includes('<a ') ? clean : htmlToText(clean));

function NotesEditor({ html, onChange }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.innerHTML = html; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const emit = () => onChange(cleanNotesHtml(ref.current.innerHTML));

  async function onKeyDown(e) {
    if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) return;
    e.preventDefault();
    let url = '';
    try { url = (await navigator.clipboard.readText()).trim(); } catch { /* clipboard blocked */ }
    if (!isUrl(url)) url = (window.prompt('Link URL', 'https://') || '').trim();
    if (!isUrl(url)) return;
    ref.current.focus();
    if (window.getSelection().isCollapsed) document.execCommand('insertHTML', false, `<a href="${escHtml(url)}">${escHtml(url)}</a>&nbsp;`);
    else document.execCommand('createLink', false, url);
    emit();
  }

  function onPaste(e) {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    if (isUrl(text.trim()) && !window.getSelection().isCollapsed) document.execCommand('createLink', false, text.trim());
    else document.execCommand('insertText', false, text);
    emit();
  }

  // Links inside an editable box don't navigate on a plain click, so Ctrl/Cmd+click opens them.
  function onClick(e) {
    const a = e.target.closest && e.target.closest('a[href]');
    if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); window.open(a.getAttribute('href'), '_blank', 'noopener'); }
  }

  return (
    <div ref={ref} contentEditable suppressContentEditableWarning onInput={emit} onKeyDown={onKeyDown} onPaste={onPaste} onClick={onClick}
      data-placeholder="Notes / next step detail — select text and press Ctrl+K to make a link. Ctrl+click a link to open it."
      className="w-full min-h-[5rem] border border-neutral-300 rounded px-2 py-1 text-sm focus:outline-none focus:border-primary-500 whitespace-pre-wrap break-words [&_a]:text-blue-600 [&_a]:underline [&_a]:cursor-pointer empty:before:content-[attr(data-placeholder)] empty:before:text-neutral-400" />
  );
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

/** ALIS butterfly in the left margin beside an input row, with a hand-lettered label (wide screens only). */
function MarginButterfly({ label }) {
  return (
    <div className="hidden xl:flex flex-col items-center absolute -left-24 w-20 top-1/2 -translate-y-1/2 pointer-events-none select-none">
      <style>{'@keyframes alis-flutter{0%,100%{transform:translateY(0) rotate(-8deg) scale(1)}50%{transform:translateY(-6px) rotate(8deg) scale(1.08)}}'}</style>
      <img src="/butterfly-icon.png" alt="" aria-hidden="true" className="h-10 w-auto drop-shadow" style={{ animation: 'alis-flutter 3.2s ease-in-out infinite' }} />
      {label && <span className="-mt-0.5 text-2xl leading-none text-accent-600 -rotate-3" style={{ fontFamily: "'Caveat Brush', 'Comic Sans MS', cursive" }}>{label}</span>}
    </div>
  );
}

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
    <div className="relative bg-white border border-neutral-200 rounded-lg shadow-sm p-4 space-y-3">
      <MarginButterfly label="Add" />
      <div className="flex gap-2">
        <input ref={inputRef} autoFocus
          className="flex-1 bg-amber-50 border border-amber-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400 focus:bg-white"
          placeholder='Capture a next step — e.g. "Oakwood call re renewal fri !"'
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        <button type="button" className="btn-accent font-semibold px-6 shadow-md hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 disabled:!bg-accent-500 disabled:opacity-50 disabled:shadow-none disabled:hover:translate-y-0" disabled={!title || busy} onClick={save}>{busy ? 'Saving…' : '+ Add task'}</button>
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
function TaskRow({ task, onChange, onError, selectMode = false, selected = false, onToggleSelect }) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(task.subject);
  const bodyText = useMemo(() => htmlToText(task.body), [task.body]);
  const cleanBody = useMemo(() => cleanNotesHtml(task.body), [task.body]);
  const [body, setBody] = useState(cleanBody);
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
    if (body !== cleanBody) { fields.body = notesForHubspot(body); opt.body = fields.body; }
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
        {selectMode ? (
          <input type="checkbox" className="mt-1 h-4 w-4 cursor-pointer accent-primary-600" title="Select (shift-click for a range)"
            checked={selected} onChange={() => {}} onClick={(e) => onToggleSelect(task.id, e.shiftKey)} />
        ) : (
          <input type="checkbox" className="mt-1 h-4 w-4 cursor-pointer" title="Mark complete"
            onChange={() => patch({ status: 'COMPLETED' }, { status: 'COMPLETED' })} />
        )}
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
          <NotesEditor html={cleanBody} onChange={setBody} />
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

// ── AI assistant ─────────────────────────────────────────────────────────
// Suggestions only. Task titles/dates/priority/company name are sent to
// Gemini via /api/ai (never notes); nothing changes in HubSpot until a
// suggestion is explicitly accepted here.
function AiAssistant({ tasks, onSetHigh, onComplete, onError }) {
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [applying, setApplying] = useState(false);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  async function run(mode) {
    setBusy(mode); setResult(null); onError('');
    try {
      const payload = tasks.map((t) => ({ id: t.id, subject: t.subject, dueAt: t.dueAt, priority: t.priority, status: t.status, companies: t.companies }));
      const res = await fetch(`/api/ai/tasks/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tasks: payload }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setResult(data);
      if (mode === 'cleanup') {
        // Pre-check what's safe to close: stale/vague items, and all but the first of each duplicate set.
        const pre = new Set();
        for (const g of data.groups) g.ids.forEach((id, i) => { if (g.kind !== 'duplicate' || i > 0) pre.add(id); });
        setChecked(pre);
      }
    } catch (e) { onError(e.message); } finally { setBusy(null); }
  }

  const dismissRanked = (id) => setResult((r) => ({ ...r, ranked: r.ranked.filter((x) => x.id !== id) }));
  const toggle = (id) => setChecked((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function completeChecked() {
    const ids = [...checked].filter((id) => byId.has(id));
    if (!ids.length || applying) return;
    if (!window.confirm(`Mark ${ids.length} task${ids.length === 1 ? '' : 's'} complete in HubSpot?`)) return;
    setApplying(true);
    const failed = await onComplete(ids);
    setApplying(false);
    const done = new Set(ids.filter((id) => !failed.includes(id)));
    setResult((r) => ({ ...r, groups: r.groups.map((g) => ({ ...g, ids: g.ids.filter((id) => !done.has(id)) })).filter((g) => g.ids.length) }));
    setChecked(new Set(failed));
  }

  const KIND = { duplicate: 'Duplicates', stale: 'Probably stale', vague: 'Too vague to act on' };
  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-neutral-700">AI assistant</span>
        <button type="button" className="px-4 py-1.5 rounded-md font-semibold text-white bg-primary-600 hover:bg-primary-700 shadow-sm hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-sm" disabled={!!busy || !tasks.length} onClick={() => run('prioritize')}>
          {busy === 'prioritize' ? 'Thinking…' : '✨ Suggest priorities'}
        </button>
        <button type="button" className="px-4 py-1.5 rounded-md font-semibold text-white bg-primary-600 hover:bg-primary-700 shadow-sm hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-sm" disabled={!!busy || !tasks.length} onClick={() => run('cleanup')}>
          {busy === 'cleanup' ? 'Reviewing…' : '🧹 Find stale & duplicates'}
        </button>
        <span className="text-xs text-neutral-400">Sends task titles, dates, priority and company names only — never notes. Nothing changes until you accept.</span>
        {result && <button type="button" className="ml-auto text-xs text-neutral-500 hover:underline" onClick={() => setResult(null)}>Close</button>}
      </div>

      {result?.mode === 'prioritize' && (
        <div className="space-y-2">
          {result.overview && <p className="text-sm text-neutral-700">{result.overview}</p>}
          <ol className="space-y-1">
            {result.ranked.map((r, i) => {
              const t = byId.get(r.id);
              if (!t) return null;
              return (
                <li key={r.id} className="flex items-start gap-2 text-sm border border-neutral-100 rounded px-2 py-1.5">
                  <span className="text-neutral-400 w-5 shrink-0">{i + 1}.</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-neutral-900">{t.priority === 'HIGH' && <span className="text-red-600 font-bold mr-1">!</span>}{t.subject}{t.companies[0] && <span className="text-xs text-primary-700 ml-2">{t.companies[0].name}</span>}</div>
                    <div className="text-xs text-neutral-500">{r.reason}</div>
                  </div>
                  {t.priority !== 'HIGH' && <button type="button" className="text-[11px] px-1.5 py-0.5 rounded border border-neutral-300 hover:bg-neutral-100 shrink-0" onClick={() => onSetHigh(t.id)}>Mark high priority</button>}
                  <button type="button" className="text-[11px] text-neutral-400 hover:underline shrink-0" onClick={() => dismissRanked(r.id)}>Dismiss</button>
                </li>
              );
            })}
          </ol>
          <p className="text-xs text-neutral-400">Looked at {result.analyzed} tasks.</p>
        </div>
      )}

      {result?.mode === 'cleanup' && (
        <div className="space-y-3">
          {result.groups.length === 0 && <p className="text-sm text-neutral-600">Nothing obviously stale or duplicated (looked at {result.analyzed} tasks).</p>}
          {Object.keys(KIND).map((kind) => {
            const groups = result.groups.filter((g) => g.kind === kind);
            if (!groups.length) return null;
            return (
              <div key={kind}>
                <h3 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide mb-1">{KIND[kind]}</h3>
                {groups.map((g, gi) => (
                  <div key={gi} className="border border-neutral-100 rounded px-2 py-1.5 mb-1">
                    <div className="text-xs text-neutral-500 mb-1">{g.reason}</div>
                    {g.ids.map((id) => {
                      const t = byId.get(id);
                      return t && (
                        <label key={id} className="flex items-start gap-2 text-sm cursor-pointer">
                          <input type="checkbox" className="mt-1" checked={checked.has(id)} onChange={() => toggle(id)} />
                          <span>{t.subject}{t.companies[0] && <span className="text-xs text-primary-700 ml-2">{t.companies[0].name}</span>}
                            {t.dueAt && <span className="text-xs text-neutral-400 ml-2">due {toInput(new Date(t.dueAt))}</span>}</span>
                        </label>
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })}
          {result.groups.length > 0 && (
            <div className="flex items-center gap-3 text-xs">
              <button type="button" className="btn-primary text-xs" disabled={!checked.size || applying} onClick={completeChecked}>{applying ? 'Completing…' : `Complete checked (${checked.size})`}</button>
              <span className="text-neutral-400">For duplicates the first task is left unchecked so you keep one.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── meeting -> tasks ─────────────────────────────────────────────────────
// Proposals come from pasted text (MeetingAssistant) or from the Drive sweep
// (MeetingInbox). Nothing is created in HubSpot until rows are checked and
// "Create selected" is hit. Notes text is sent to Gemini as-is, so this is for
// account-level meetings only.
function ProposalReview({ analysis, companies, onCreated, onError, onDone }) {
  const resolveCompany = (name, fallbackText) => {
    if (name) {
      const exact = companies.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (exact) return exact.id;
    }
    return matchCompanies(`${name || ''} ${fallbackText || ''}`, companies)[0]?.id ?? null;
  };
  const [rows, setRows] = useState(() => {
    const due = (d, plusDays) => d || toInput(addDays(new Date(), plusDays));
    let n = 0;
    return [
      ...analysis.tasks.map((t) => ({ key: `r${n++}`, kind: 'task', title: t.title, companyId: resolveCompany(t.company, t.title), due: due(t.dueDate, 3), high: t.priority === 'HIGH', checked: true, note: t.evidence })),
      ...analysis.waitingOn.map((w) => ({ key: `r${n++}`, kind: 'followup', title: w.followUpTitle, companyId: resolveCompany(w.company, w.followUpTitle), due: due(w.followUpDate, 7), high: false, checked: false, note: `Waiting on ${w.who}: ${w.what}` })),
      ...analysis.notes.map((nt) => ({ key: `r${n++}`, kind: 'note', title: nt.body, companyId: resolveCompany(nt.company, nt.body), checked: false })),
    ];
  });
  const [creating, setCreating] = useState(false);

  const patchRow = (key, fields) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...fields } : r)));
  const selected = rows.filter((r) => r.checked);
  const needsCompany = selected.some((r) => r.kind === 'note' && !r.companyId);

  async function createSelected() {
    if (!selected.length || creating || needsCompany) return;
    setCreating(true); onError('');
    const failed = [];
    const done = new Set();
    for (const r of selected) {
      try {
        if (r.kind === 'note') await api('/notes', { method: 'POST', body: { companyId: r.companyId, body: r.title } });
        else onCreated(await api('', { method: 'POST', body: { subject: r.title.trim(), dueAt: atNine(fromInput(r.due)).toISOString(), priority: r.high ? 'HIGH' : 'NONE', companyId: r.companyId } }));
        done.add(r.key);
      } catch (e) { failed.push(`"${r.title.slice(0, 40)}": ${e.message}`); }
    }
    setRows((rs) => rs.filter((r) => !done.has(r.key)));
    if (failed.length) onError(`${done.size} created, ${failed.length} failed — ${failed.join('; ')}`);
    setCreating(false);
  }

  const LABEL = { task: 'Task', followup: 'Follow-up', note: 'Note' };
  return (
    <div className="space-y-3">
      {analysis.summary && <p className="text-sm text-neutral-700">{analysis.summary}</p>}
      {analysis.blockers.length > 0 && (
        <div className="text-sm border border-amber-200 bg-amber-50 rounded p-2">
          <div className="text-xs font-semibold text-amber-800 uppercase tracking-wide mb-1">Blockers raised</div>
          <ul className="list-disc pl-5">{analysis.blockers.map((b, i) => <li key={i}>{b.text}{b.company && <span className="text-xs text-amber-700 ml-1">({b.company})</span>}</li>)}</ul>
        </div>
      )}
      {rows.length === 0 && <p className="text-sm text-neutral-500">No proposals left.</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.key} className="border border-neutral-100 rounded p-2 space-y-1.5">
            <div className="flex items-start gap-2">
              <input type="checkbox" className="mt-1.5" checked={r.checked} onChange={(e) => patchRow(r.key, { checked: e.target.checked })} />
              <span className="text-[11px] px-1.5 py-0.5 mt-0.5 rounded bg-neutral-100 text-neutral-600 shrink-0">{LABEL[r.kind]}</span>
              {r.kind === 'note'
                ? <textarea className="flex-1 border border-neutral-300 rounded px-2 py-1 text-sm h-16" value={r.title} onChange={(e) => patchRow(r.key, { title: e.target.value })} />
                : <input className="flex-1 border border-neutral-300 rounded px-2 py-1 text-sm" value={r.title} onChange={(e) => patchRow(r.key, { title: e.target.value })} />}
            </div>
            <div className="flex flex-wrap items-center gap-3 pl-6 text-xs">
              <CompanyPicker companies={companies} candidates={[]} value={r.companyId} onChange={(id) => patchRow(r.key, { companyId: id })} />
              {r.kind !== 'note' && <>
                <label className="flex items-center gap-1">Due <input type="date" className="border border-neutral-300 rounded px-1 py-0.5" value={r.due} onChange={(e) => e.target.value && patchRow(r.key, { due: e.target.value })} /></label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={r.high} onChange={(e) => patchRow(r.key, { high: e.target.checked })} /> High priority</label>
              </>}
              {r.note && <span className="text-neutral-400 italic">{r.note}</span>}
              {r.kind === 'note' && !r.companyId && <span className="text-amber-700">Pick a company to save this note</span>}
            </div>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-3 text-xs">
        {rows.length > 0 && (
          <button type="button" className="btn-primary text-xs" disabled={!selected.length || creating || needsCompany} onClick={createSelected}>
            {creating ? 'Creating…' : `Create selected in HubSpot (${selected.length})`}
          </button>
        )}
        {onDone && <button type="button" className="px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-100" onClick={onDone}>{rows.length ? 'Dismiss meeting' : 'Done'}</button>}
        <span className="text-neutral-400">Tasks and follow-ups are created as tasks assigned to you; notes are saved on the company record.</span>
      </div>
    </div>
  );
}

function MeetingAssistant({ companies, onCreated, onError, open, onToggle }) {
  const [text, setText] = useState('');
  const [meetingDate, setMeetingDate] = useState(toInput(new Date()));
  const [busy, setBusy] = useState(false);
  const [analysis, setAnalysis] = useState(null);

  async function analyze() {
    setBusy(true); onError(''); setAnalysis(null);
    try {
      const res = await fetch('/api/ai/meeting', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript: text, meetingDate }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setAnalysis(data);
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm p-3 space-y-3">
      <button type="button" className="flex items-center gap-2 text-sm font-semibold text-neutral-700" onClick={onToggle} aria-expanded={open}>
        <span className="text-xs text-neutral-400">{open ? '▼' : '▶'}</span> Meeting → tasks
        <span className="text-xs font-normal text-neutral-400">paste a transcript or notes; review proposals before anything is created</span>
      </button>
      {open && (
        <div className="space-y-3">
          <textarea className="w-full border border-neutral-300 rounded px-2 py-1.5 text-sm h-40" placeholder="Paste the transcript or your notes from Read AI, Gong, etc."
            value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1">Meeting date <input type="date" className="border border-neutral-300 rounded px-1 py-0.5" value={meetingDate} onChange={(e) => e.target.value && setMeetingDate(e.target.value)} /></label>
            <button type="button" className="btn-primary text-xs" disabled={busy || text.trim().length < 40} onClick={analyze}>{busy ? 'Reading…' : 'Find follow-ups'}</button>
            <span className="text-neutral-400">The full text is sent to Gemini — paste account-level meetings only, nothing with resident names or health details.</span>
          </div>
          {analysis && <ProposalReview key={analysis.summary} analysis={analysis} companies={companies} onCreated={onCreated} onError={onError} onDone={() => setAnalysis(null)} />}
        </div>
      )}
    </div>
  );
}

// Meetings found by the server's Drive sweep ("Notes by Gemini" docs), each
// with its proposals waiting for review.
function MeetingInbox({ companies, onCreated, onError, open, onToggle }) {
  const [data, setData] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [sweeping, setSweeping] = useState(false);

  const load = useCallback(async () => {
    try { const r = await fetch('/api/meetings'); if (r.ok) setData(await r.json()); } catch { /* inbox is optional */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function sweepNow() {
    setSweeping(true); onError('');
    try {
      const r = await fetch('/api/meetings/sweep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
      setData(body);
      if (body.last?.error) onError(body.last.error);
    } catch (e) { onError(e.message); } finally { setSweeping(false); }
  }

  async function dismiss(fileId) {
    try { await fetch(`/api/meetings/${fileId}/dismiss`, { method: 'POST' }); } catch { /* ignore */ }
    setData((d) => ({ ...d, pending: d.pending.filter((m) => m.fileId !== fileId) }));
    setOpenId(null);
  }

  if (!data) return null;
  const pending = data.pending || [];
  return (
    <div className="bg-white border border-neutral-200 rounded-lg shadow-sm p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="flex items-center gap-2 text-sm font-semibold text-neutral-700" onClick={onToggle} aria-expanded={open}>
          <span className="text-xs text-neutral-400">{open ? '▼' : '▶'}</span> Meeting inbox
          <span className={`text-xs font-normal px-1.5 rounded-full ${pending.length ? 'bg-primary-50 text-primary-700' : 'text-neutral-400'}`}>{pending.length}</span>
        </button>
        <span className="text-xs text-neutral-400">
          {data.connected ? `Swept automatically from ${[data.drive && 'your Meet notes folder', data.readAi && 'Read AI'].filter(Boolean).join(' and ')}` : 'No source connected yet — open /api/google/oauth/start (Drive) or /api/readai/oauth/start (Read AI) once'}
          {data.last?.at && ` · last sweep ${new Date(data.last.at).toLocaleTimeString()}`}
        </span>
        {data.connected && <button type="button" className="ml-auto text-xs font-semibold text-white px-3 py-1.5 rounded-md bg-accent-500 hover:bg-accent-600 shadow-sm hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all disabled:opacity-50 disabled:hover:translate-y-0" disabled={sweeping || data.running} onClick={async () => { await sweepNow(); }}>{sweeping || data.running ? 'Sweeping…' : 'Sweep now'}</button>}
      </div>
      {open && (
        <div className="space-y-2">
          {pending.length === 0 && <p className="text-sm text-neutral-500">No meetings waiting for review.</p>}
          {pending.map((m) => (
            <div key={m.fileId} className="border border-neutral-100 rounded p-2">
              <button type="button" className="w-full flex items-center gap-2 text-left text-sm" onClick={() => setOpenId(openId === m.fileId ? null : m.fileId)}>
                <span className="text-xs text-neutral-400">{openId === m.fileId ? '▼' : '▶'}</span>
                <span className="flex-1 min-w-0 truncate text-neutral-900">{m.title.replace(/\s*-\s*Notes by Gemini\s*$/i, '')}</span>
                <span className="text-xs text-neutral-400 shrink-0">{m.analysis.tasks.length} tasks · {m.analysis.waitingOn.length} follow-ups · {m.analysis.notes.length} notes</span>
              </button>
              {openId === m.fileId && (
                <div className="mt-2">
                  {m.url && <a href={m.url} target="_blank" rel="noreferrer" className="text-xs text-primary-600 hover:underline">{m.fileId.startsWith('readai-') ? 'Open in Read AI' : 'Open the notes doc'}</a>}
                  <ProposalReview analysis={m.analysis} companies={companies} onCreated={onCreated} onError={onError} onDone={() => dismiss(m.fileId)} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────
const BUCKETS = [
  { key: 'high', label: 'High priority', color: 'text-red-700', pill: 'bg-red-600 border-red-600 hover:bg-red-700' },
  { key: 'overdue', label: 'Overdue', color: 'text-red-700', pill: 'bg-rose-500 border-rose-500 hover:bg-rose-600' },
  { key: 'today', label: 'Today', color: 'text-amber-700', pill: 'bg-amber-500 border-amber-500 hover:bg-amber-600' },
  { key: 'week', label: 'This week', color: 'text-primary-700', pill: 'bg-primary-600 border-primary-600 hover:bg-primary-700' },
  { key: 'later', label: 'Later', color: 'text-neutral-600', pill: 'bg-neutral-500 border-neutral-500 hover:bg-neutral-600' },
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
  const [collapsed, setCollapsed] = useState({ inbox: true, meeting: true, high: true, overdue: true, week: true, later: true, none: true, report: true });
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastClickedRef = useRef(null);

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
    for (const t of visible) { g[bucketOf(t)].push(t); if (t.priority === 'HIGH') g.high.push(t); }
    // Overdue reads nearest-first: the 2-day-old task matters more than the 2-year-old one.
    g.overdue.sort((a, b) => b.dueAt.localeCompare(a.dueAt));
    return g;
  }, [visible]);

  const toggleCollapsed = (key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  function jumpTo(key) {
    setCollapsed((c) => ({ ...c, [key]: false }));
    // Wait a tick so a just-expanded section has its height before scrolling.
    setTimeout(() => document.getElementById(`tasks-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  }

  // Selection is always limited to what's currently visible, so a filter
  // change can never leave hidden tasks in a bulk-complete.
  const overdueIds = useMemo(() => grouped.overdue.map((t) => t.id), [grouped.overdue]);
  const selectedIds = useMemo(() => overdueIds.filter((id) => selected.has(id)), [overdueIds, selected]);

  function toggleSelect(id, shift) {
    const shown = showAll.overdue ? overdueIds : overdueIds.slice(0, BUCKET_CAP);
    setSelected((prev) => {
      const next = new Set(prev);
      const last = lastClickedRef.current;
      if (shift && last && shown.includes(last) && shown.includes(id)) {
        const [a, b] = [shown.indexOf(last), shown.indexOf(id)].sort((x, y) => x - y);
        const turnOn = !prev.has(id);
        for (const rid of shown.slice(a, b + 1)) (turnOn ? next.add(rid) : next.delete(rid));
      } else if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    lastClickedRef.current = id;
  }

  function exitSelectMode() { setSelectMode(false); setSelected(new Set()); lastClickedRef.current = null; }

  async function bulkComplete() {
    const ids = selectedIds;
    if (!ids.length || bulkBusy) return;
    if (!window.confirm(`Mark ${ids.length} overdue task${ids.length === 1 ? '' : 's'} complete in HubSpot?`)) return;
    setBulkBusy(true); setError('');
    try {
      const r = await api('/bulk-complete', { method: 'POST', body: { ids } });
      const done = new Set(r.completed);
      setTasks((prev) => prev.map((t) => (done.has(t.id) ? { ...t, status: 'COMPLETED' } : t)));
      if (r.failed.length) {
        setSelected(new Set(r.failed));
        setError(`${r.completed.length} completed, ${r.failed.length} failed — they're still selected so you can retry.`);
      } else exitSelectMode();
    } catch (e) { setError(e.message); } finally { setBulkBusy(false); }
  }

  const handleCreated = (t) => { recentRef.current.push({ at: Date.now(), task: t }); setTasks((prev) => [t, ...prev]); };

  async function setHigh(id) {
    const prev = tasks.find((t) => t.id === id);
    replaceTask({ ...prev, priority: 'HIGH' });
    try { await api(`/${id}`, { method: 'PATCH', body: { priority: 'HIGH' } }); }
    catch (e) { replaceTask(prev); setError(e.message); }
  }

  /** Completes tasks via the batch endpoint; returns the ids that failed. */
  async function completeIds(ids) {
    try {
      const r = await api('/bulk-complete', { method: 'POST', body: { ids } });
      const done = new Set(r.completed);
      setTasks((prev) => prev.map((t) => (done.has(t.id) ? { ...t, status: 'COMPLETED' } : t)));
      if (r.failed.length) setError(`${r.completed.length} completed, ${r.failed.length} failed — they're still checked so you can retry.`);
      return r.failed;
    } catch (e) { setError(e.message); return ids; }
  }

  const pills = [...BUCKETS.filter((b) => grouped[b.key].length > 0).map((b) => ({ key: b.key, label: b.label, n: grouped[b.key].length, pill: b.pill })),
    { key: 'report', label: 'Reporting', n: null, pill: 'bg-emerald-600 border-emerald-600 hover:bg-emerald-700' }];

  const destinations = [
    { key: 'ai', label: 'AI assistant' },
    ...BUCKETS.filter((b) => grouped[b.key].length > 0).map((b) => ({ key: b.key, label: b.label })),
    { key: 'email', label: 'Client emails waiting on me' },
    { key: 'inbox', label: 'Meeting inbox' },
    { key: 'meeting', label: 'Meeting → tasks' },
    { key: 'report', label: 'Tasks reporting' },
  ].sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div id="tasks-top" className="flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">Tasks</h1>
          <p className="text-sm text-neutral-600 mt-1">
            Open HubSpot tasks on my accounts. Everything here saves straight to the HubSpot task — tickets still carry the project work.
            <InfoTip title="Working in Tasks" width="w-72">
              Edits made here are written directly to the HubSpot task, so there is no separate save-to-HubSpot step.
              <TipP>Project-level work and history still belong on the ticket, not the task.</TipP>
              <TipP>Use <strong>Refresh</strong> to pull the latest tasks from HubSpot.</TipP>
            </InfoTip>
          </p>
        </div>
        <button type="button" className="text-sm font-semibold text-white px-4 py-1.5 rounded-md bg-accent-500 hover:bg-accent-600 shadow-sm hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all disabled:opacity-60 disabled:hover:translate-y-0" onClick={load} disabled={loading}>{loading ? 'Loading…' : '↻ Refresh'}</button>
      </div>

      <CaptureBar companies={companies} onCreated={handleCreated} />

      <div id="tasks-ai" className="scroll-mt-4">
        <AiAssistant tasks={visible} onSetHigh={setHigh} onComplete={completeIds} onError={setError} />
      </div>

      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3">{error}</div>}

      <div className="relative flex items-center gap-4 text-sm bg-white border border-neutral-200 rounded-lg shadow-sm p-3">
        <MarginButterfly label="Filter" />
        <input className="flex-1 min-w-[20rem] bg-amber-50 border border-amber-300 rounded px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-amber-400 focus:bg-white" placeholder="Filter by task or company…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="flex items-center gap-1 text-neutral-600"><input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Assigned to me only</label>
        <span className="ml-auto text-neutral-500">{visible.length} open</span>
      </div>

      <div className="flex flex-wrap gap-2 -mt-2">
        {pills.map((p) => (
          <button type="button" key={p.key} onClick={() => jumpTo(p.key)}
            className={`text-xs font-semibold text-white px-3.5 py-1.5 rounded-full border shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 ${p.pill}`}>
            {p.label}{p.n != null && <span className="ml-1.5 px-1.5 rounded-full bg-white/25 text-white">{p.n}</span>}
          </button>
        ))}
      </div>

      {loading && tasks.length === 0 && <div className="text-sm text-neutral-500">Pulling tasks from HubSpot (about 5 seconds)…</div>}

      {BUCKETS.map((b) => grouped[b.key].length > 0 && (
        <section key={b.key} id={`tasks-${b.key}`} className="bg-white border border-neutral-200 rounded-lg shadow-sm scroll-mt-4">
          <div className={`flex items-center gap-3 px-3 py-2 ${collapsed[b.key] ? '' : 'border-b border-neutral-200'}`}>
            <button type="button" className={`flex items-center gap-2 text-sm font-semibold ${b.color}`} onClick={() => toggleCollapsed(b.key)} aria-expanded={!collapsed[b.key]}>
              <span className="text-xs text-neutral-400">{collapsed[b.key] ? '▶' : '▼'}</span>
              {b.label} <span className="text-neutral-400 font-normal">({grouped[b.key].length})</span>
            </button>
            {b.key === 'overdue' && !collapsed.overdue && (
              <div className="ml-auto flex items-center gap-3 text-xs">
                {selectMode ? (
                  <>
                    <label className="flex items-center gap-1 text-neutral-600 cursor-pointer">
                      <input type="checkbox" checked={selectedIds.length === overdueIds.length && overdueIds.length > 0}
                        onChange={(e) => setSelected(e.target.checked ? new Set(overdueIds) : new Set())} />
                      Select all {overdueIds.length}
                    </label>
                    <span className="text-neutral-500">{selectedIds.length} selected</span>
                    <button type="button" className="btn-primary text-xs" disabled={!selectedIds.length || bulkBusy} onClick={bulkComplete}>
                      {bulkBusy ? 'Completing…' : `Complete selected (${selectedIds.length})`}
                    </button>
                    <button type="button" className="text-neutral-600 hover:underline" onClick={exitSelectMode} disabled={bulkBusy}>Cancel</button>
                  </>
                ) : (
                  <button type="button" className="px-2 py-1 rounded border border-neutral-300 text-neutral-700 hover:bg-neutral-100" onClick={() => setSelectMode(true)}>Select</button>
                )}
              </div>
            )}
          </div>
          {!collapsed[b.key] && <ul>
            {(showAll[b.key] ? grouped[b.key] : grouped[b.key].slice(0, BUCKET_CAP)).map((t) => (
              <TaskRow key={t.id} task={t} onChange={replaceTask} onError={setError}
                selectMode={b.key === 'overdue' && selectMode} selected={selected.has(t.id)} onToggleSelect={toggleSelect} />
            ))}
          </ul>}
          {!collapsed[b.key] && grouped[b.key].length > BUCKET_CAP && (
            <button type="button" className="w-full text-xs text-primary-600 py-2 border-t border-neutral-100 hover:bg-neutral-50"
              onClick={() => setShowAll({ ...showAll, [b.key]: !showAll[b.key] })}>
              {showAll[b.key] ? `Show first ${BUCKET_CAP} only` : `Show all ${grouped[b.key].length}`}
            </button>
          )}
        </section>
      ))}

      <section id="tasks-report" className="bg-white border border-neutral-200 rounded-lg shadow-sm scroll-mt-4">
        <div className={`px-3 py-2 ${collapsed.report ? '' : 'border-b border-neutral-200'}`}>
          <button type="button" className="flex items-center gap-2 text-sm font-semibold text-neutral-700" onClick={() => toggleCollapsed('report')} aria-expanded={!collapsed.report}>
            <span className="text-xs text-neutral-400">{collapsed.report ? '▶' : '▼'}</span>
            Tasks reporting <span className="text-neutral-400 font-normal">— open, overdue and closed over time</span>
          </button>
        </div>
        {!collapsed.report && <div className="p-4"><TasksReport /></div>}
      </section>

      <div id="tasks-inbox" className="scroll-mt-4">
        <MeetingInbox companies={companies} onError={setError} onCreated={handleCreated} open={!collapsed.inbox} onToggle={() => toggleCollapsed('inbox')} />
      </div>

      <div id="tasks-email" className="scroll-mt-4">
        <EmailWaiting onError={setError} onCreated={handleCreated} />
      </div>

      <div id="tasks-meeting" className="scroll-mt-4">
        <MeetingAssistant companies={companies} onError={setError} onCreated={handleCreated} open={!collapsed.meeting} onToggle={() => toggleCollapsed('meeting')} />
      </div>

      {!loading && visible.length === 0 && !error && <div className="text-sm text-neutral-500">No open tasks. Add one above.</div>}

      <FloatingSectionNav
        watchSectionId="tasks-top"
        sections={[{ category: 'Jump to', items: destinations.map((d) => d.label) }]}
        onSelect={(label) => jumpTo(destinations.find((d) => d.label === label).key)}
      />
      <BackToTopButton />
    </div>
  );
}
