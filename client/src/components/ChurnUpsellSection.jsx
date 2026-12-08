import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * AI churn & upsell signals — read-only. Each account is scored 0-100 on both
 * scales against a fixed rubric (server/services/ai/portfolioSignals.js) using
 * ticket, deal, aging and health-score history. The "Check" column flags
 * where the AI disagrees with the dashboard's own Health Score, which is the
 * spot-check list. The last run is kept server-side until it restarts.
 */
const BAND_STYLE = {
  high: 'bg-red-50 text-red-700 border-red-200',
  medium: 'bg-amber-50 text-amber-700 border-amber-200',
  low: 'bg-green-50 text-green-700 border-green-200',
};
// For upsell, "high" is the good end.
const UPSELL_STYLE = { high: BAND_STYLE.low, medium: BAND_STYLE.medium, low: 'bg-neutral-50 text-neutral-500 border-neutral-200' };

function Pill({ value, band, styles = BAND_STYLE }) {
  return <span className={`inline-block min-w-[2.5rem] text-center text-xs font-semibold px-1.5 py-0.5 rounded border ${styles[band]}`}>{value}</span>;
}

export default function ChurnUpsellSection({ onOpenAccount }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sort, setSort] = useState('churn');
  const [onlyChecks, setOnlyChecks] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account-health/ai-signals');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      setData(body); setBusy(!!body.running);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run() {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/account-health/ai-signals/run', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
      setData(body);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  const rows = useMemo(() => {
    let r = data?.results || [];
    if (onlyChecks) r = r.filter((x) => x.disagreement);
    const key = { churn: (x) => -x.churnRisk, upsell: (x) => -x.upsellPotential, arr: (x) => -(x.arrCents || 0), health: (x) => x.healthScore ?? 999 }[sort];
    return [...r].sort((a, b) => key(a) - key(b) || a.name.localeCompare(b.name));
  }, [data, sort, onlyChecks]);

  const toggle = (id) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const checks = (data?.results || []).filter((x) => x.disagreement).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" className="btn-primary text-sm" disabled={busy} onClick={run}>
          {busy ? 'Analyzing the portfolio (about a minute)…' : data?.results ? 'Re-run analysis' : 'Run analysis'}
        </button>
        {data?.at && <span className="text-xs text-neutral-500">Last run {new Date(data.at).toLocaleString()} · {data.analyzed} accounts</span>}
        {data?.results && (
          <>
            <label className="flex items-center gap-1 text-xs text-neutral-600">Sort
              <select className="border border-neutral-300 rounded px-1 py-0.5" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="churn">Churn risk</option><option value="upsell">Upsell potential</option><option value="arr">ARR</option><option value="health">Health score (lowest)</option>
              </select>
            </label>
            <label className="flex items-center gap-1 text-xs text-neutral-600"><input type="checkbox" checked={onlyChecks} onChange={(e) => setOnlyChecks(e.target.checked)} /> Only spot-checks ({checks})</label>
          </>
        )}
      </div>
      <p className="text-xs text-neutral-400">
        Scored by Gemini on a fixed rubric from ticket, deal, aging and health-score history — account-level facts only. It is a second opinion, not a replacement for the Health Score; the Check column marks where the two disagree. Emails and call transcripts aren&apos;t part of this.
      </p>
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
      {!data?.results && !busy && <p className="text-sm text-neutral-500 italic">No analysis yet — run one to score every account.</p>}

      {data?.results && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-neutral-500">
                <th className="py-1">Account</th><th className="py-1 text-center">Health</th><th className="py-1 text-center">Churn risk</th>
                <th className="py-1 text-center">Upsell</th><th className="py-1">Confidence</th><th className="py-1">Check</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <FragmentRow key={r.id} r={r} open={expanded.has(r.id)} onToggle={() => toggle(r.id)} onOpenAccount={onOpenAccount} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function FragmentRow({ r, open, onToggle, onOpenAccount }) {
  return (
    <>
      <tr className="border-t border-neutral-100 hover:bg-neutral-50 cursor-pointer" onClick={onToggle}>
        <td className="py-1.5">
          <span className="text-xs text-neutral-400 mr-1">{open ? '▼' : '▶'}</span>
          {r.name}
          {onOpenAccount && <button type="button" className="ml-2 text-xs text-cool-glacier hover:underline" onClick={(e) => { e.stopPropagation(); onOpenAccount(r.id); }}>open</button>}
        </td>
        <td className="py-1.5 text-center text-neutral-700">{r.healthScore ?? '—'}</td>
        <td className="py-1.5 text-center"><Pill value={r.churnRisk} band={r.churnBand} /></td>
        <td className="py-1.5 text-center"><Pill value={r.upsellPotential} band={r.upsellBand} styles={UPSELL_STYLE} /></td>
        <td className="py-1.5 text-xs text-neutral-500">{r.confidence.toLowerCase()}</td>
        <td className="py-1.5 text-xs text-amber-700">{r.disagreement || ''}</td>
      </tr>
      {open && (
        <tr className="bg-neutral-50">
          <td colSpan={6} className="px-6 py-2 text-sm text-neutral-700">
            <p>{r.explanation}</p>
            {r.drivers.length > 0 && <p className="text-xs text-neutral-500 mt-1">Drivers: {r.drivers.join(' · ')}</p>}
          </td>
        </tr>
      )}
    </>
  );
}
