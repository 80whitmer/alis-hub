import { useEffect, useState } from 'react';

/**
 * Outcome panel for a ret-care-points job (see server/api/retCarePoints.js): run summary,
 * what needs a human decision (grouped by why), per-domain results, every answer's old → new value,
 * and template rows that matched nothing. Used in the Job Board drawer and on the full job page.
 * Polls while the job is still running.
 */
const RESULT_STYLE = {
  changed: 'bg-emerald-100 text-emerald-700',
  'would-change': 'bg-sky-100 text-sky-700',
  flagged: 'bg-amber-100 text-amber-700',
  FAILED: 'bg-red-100 text-red-700',
  'VERIFY-FAILED': 'bg-red-100 text-red-700',
};

// Why a row needs a human, highest risk first.
const KINDS = [
  ['mismatch', 'Applied — differs from sheet baseline', 'bg-orange-100 text-orange-800'],
  ['ambiguous', 'Ambiguous match', 'bg-red-100 text-red-700'],
  ['review', 'Possible match (not applied)', 'bg-amber-100 text-amber-800'],
  ['no-match', 'No sheet row for this item', 'bg-neutral-200 text-neutral-700'],
];
const KIND = Object.fromEntries(KINDS.map(([k, label, cls]) => [k, { label, cls }]));

export default function RetCarePointsReport({ job }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('attention');
  const [showUnused, setShowUnused] = useState(false);
  const running = job.status === 'running' || job.status === 'pending';

  useEffect(() => {
    let alive = true;
    const load = () => fetch(`/api/ret-care-points/${job.id}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `Failed to load (${r.status})`);
        if (alive) {
          setReport(data); setError(null);
          // Land on what needs attention if there is any, otherwise on everything.
          setFilter((f) => (f === 'attention' && !(data.rows || []).some((x) => x.attention) ? 'all' : f));
        }
      })
      .catch((e) => { if (alive) setError(e.message); });
    load();
    const t = running ? setInterval(load, 5000) : null;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [job.id, running]);

  if (!report) {
    return <p className={`text-sm ${error && !running ? 'text-neutral-500' : 'text-neutral-400'}`}>{running ? 'The report is written when the job finishes…' : (error || 'Loading report…')}</p>;
  }

  const s = report.stats || {};
  const allRows = report.rows || [];
  const attnRows = allRows.filter((r) => r.attention);
  const kindCount = (k) => attnRows.filter((r) => r.attention === k).length;
  const unused = report.templateUnused || [];

  const filters = [
    ['attention', `Needs attention (${attnRows.length})`],
    ...KINDS.filter(([k]) => kindCount(k)).map(([k, label]) => [`kind:${k}`, `${label.split(' — ')[0]} (${kindCount(k)})`]),
    ['applied', 'Applied'],
    ['failed', 'Failed'],
    ['all', 'All'],
  ];
  const rows = allRows.filter((r) => {
    if (filter === 'all') return true;
    if (filter === 'attention') return !!r.attention;
    if (filter.startsWith('kind:')) return r.attention === filter.slice(5);
    if (filter === 'applied') return r.result === 'changed' || r.result === 'would-change';
    if (filter === 'failed') return /FAILED/.test(r.result);
    return true;
  }).sort((a, b) => {
    const o = (r) => { const i = KINDS.findIndex(([k]) => k === r.attention); return i < 0 ? 9 : i; };
    return o(a) - o(b);
  });

  return (
    <div className="space-y-4 text-sm">
      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`px-2 py-0.5 rounded text-xs font-semibold ${report.dryRun ? 'bg-sky-100 text-sky-700' : 'bg-violet-100 text-violet-700'}`}>
            {report.legacy ? 'Run' : report.dryRun ? 'DRY RUN — nothing saved' : 'LIVE — saved to the draft'}
          </span>
          {report.matchMode && <span className="px-2 py-0.5 rounded text-xs bg-neutral-100 text-neutral-600">matched by {report.matchMode}</span>}
          {report.status === 'failed' && <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">Job error</span>}
        </div>
        {report.toolName && <p className="mt-2 text-neutral-600">Tool: <span className="font-medium text-primary-900">{report.toolName}</span></p>}
        {report.finishedAt && <p className="text-xs text-neutral-400">Finished {new Date(report.finishedAt).toLocaleString()}</p>}
        {report.error && <p className="mt-2 text-xs text-red-600 whitespace-pre-wrap">{report.error}</p>}
      </div>

      <div className="grid grid-cols-5 gap-2 text-center">
        {[['Applied', (s.changed || 0) + (s.wouldChange || 0), 'text-emerald-700'], ['At target', s.alreadyAtTarget, 'text-neutral-500'], ['Attention', attnRows.length, 'text-amber-700'], ['No sheet match', unused.length, 'text-neutral-500'], ['Failed', s.failed, 'text-red-700']].map(([label, n, c]) => (
          <div key={label} className="p-2 rounded border border-neutral-200 bg-white">
            <p className={`text-lg font-bold ${n ? c : 'text-neutral-300'}`}>{n ?? 0}</p>
            <p className="text-[11px] text-neutral-500">{label}</p>
          </div>
        ))}
      </div>

      {(report.domains || []).length > 0 && (
        <details>
          <summary className="font-semibold text-primary-900 cursor-pointer">Domains ({report.domains.length})</summary>
          <ul className="mt-1 divide-y divide-neutral-100 border border-neutral-200 rounded bg-white">
            {report.domains.map((d) => (
              <li key={d.name} className="px-3 py-1.5 flex items-center justify-between gap-3">
                <span className="truncate">{d.name}</span>
                <span className={`text-xs shrink-0 ${d.status === 'failed' ? 'text-red-600' : 'text-neutral-500'}`}>{d.detail}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex gap-1 flex-wrap">
            {filters.map(([k, label]) => (
              <button key={k} onClick={() => setFilter(k)} className={`px-2 py-0.5 rounded text-xs border ${filter === k ? 'bg-black text-white border-black' : 'bg-white text-neutral-600 border-neutral-200'}`}>{label}</button>
            ))}
          </div>
          <div className="flex gap-3 shrink-0 text-xs">
            {!report.legacy && <a href={`/api/ret-care-points/${job.id}/xlsx`} className="text-accent-700 underline" title="Iteration workbook: needs-attention tab with a Decision column, applied, unused sheet rows">📥 Excel</a>}
            <a href={`/api/ret-care-points/${job.id}/csv`} className="text-accent-700 underline">CSV</a>
          </div>
        </div>
        {rows.length === 0 ? <p className="text-xs text-neutral-400">Nothing in this view.</p> : (
          <div className="border border-neutral-200 rounded bg-white overflow-x-auto max-h-[28rem] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-neutral-50 text-neutral-500 sticky top-0">
                <tr><th className="text-left p-2">Answer / Need</th><th className="text-right p-2">Tool</th><th className="text-right p-2">New</th><th className="text-left p-2">Result</th></tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-neutral-100 align-top">
                    <td className="p-2">
                      {r.attention && KIND[r.attention] && <span className={`inline-block mb-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${KIND[r.attention].cls}`}>{KIND[r.attention].label}</span>}
                      <p className="font-medium text-primary-900">{r.need || r.answer}</p>
                      <p className="text-neutral-400">{r.domain} › {r.q}</p>
                      {r.matched && <p className="text-neutral-500">Sheet row: <span className="font-medium">{r.matched}</span>{r.score !== '' && r.score != null ? ` (${r.score}%)` : ''}</p>}
                      {r.suggest ? <p className="mt-1 text-amber-800 bg-amber-50 rounded px-1.5 py-1">→ {r.suggest}</p> : (r.note && <p className="text-neutral-400 italic">{r.note}</p>)}
                    </td>
                    <td className="p-2 text-right tabular-nums">{r.old}</td>
                    <td className="p-2 text-right tabular-nums">{r.new === '' || r.new == null ? '—' : r.new}</td>
                    <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${RESULT_STYLE[r.result] || 'bg-neutral-100 text-neutral-600'}`}>{r.result}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {unused.length > 0 && (
        <div>
          <button onClick={() => setShowUnused((v) => !v)} className="font-semibold text-primary-900 text-left">
            {showUnused ? '▾' : '▸'} Sheet rows that matched no answer ({unused.length})
          </button>
          {showUnused && (
            <div className="mt-1 border border-neutral-200 rounded bg-white max-h-64 overflow-y-auto">
              <p className="px-2 py-1 text-xs text-neutral-500 bg-neutral-50">{unused[0].suggest}</p>
              <ul className="divide-y divide-neutral-100">
                {unused.map((u, i) => (
                  <li key={i} className="px-2 py-1 flex justify-between gap-3 text-xs"><span className="truncate">{u.label}</span><span className="tabular-nums text-neutral-500 shrink-0">→ {u.newPoints}</span></li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {report.note && <p className="text-xs text-neutral-400">{report.note}</p>}
    </div>
  );
}
