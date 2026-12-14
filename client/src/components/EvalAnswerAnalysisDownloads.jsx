import { useEffect, useState } from 'react';

/**
 * Download card for a completed evaluation-answer-analysis job — one .xlsx
 * (see server/api/evalAnswerAnalysis.js). Shared by the Jobs drawer and the full job page.
 */
export default function EvalAnswerAnalysisDownloads({ jobId }) {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    fetch(`/api/eval-answer-analysis/${jobId}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `Failed to load (${r.status})`);
        setSummary(data);
      })
      .catch((err) => setError(err.message));
  }, [jobId]);

  async function download() {
    setDownloading(true);
    try {
      const res = await fetch(`/api/eval-answer-analysis/${jobId}/download`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${res.status})`);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = summary.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`Download failed: ${err.message}`);
    } finally {
      setDownloading(false);
    }
  }

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!summary) return <p className="text-sm text-neutral-400">Loading report…</p>;

  const s = summary.stats;
  const cv = summary.coverage;
  return (
    <div className="space-y-3">
      <div className="p-3 rounded border border-neutral-200 bg-white flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-primary-900">{summary.companyName}</p>
          <p className="text-xs text-neutral-600 mt-1 break-words">“{summary.question}”{summary.answers?.length ? ` → ${summary.answers.join('; ')}` : ''}</p>
          <p className="text-xs text-neutral-500 mt-1">
            {s.residentsAffected} residents ({s.currentlyAffected} on their most current evaluation) · {s.evaluationsAffected} evaluations
            · {s.communities} communit{s.communities === 1 ? 'y' : 'ies'}
          </p>
          <p className="text-xs text-neutral-400 mt-1">
            {summary.scope === 'current' ? 'Most current evaluation only' : 'Every evaluation'}
            {summary.startDate ? ` · from ${summary.startDate}` : ''}{summary.endDate ? ` · through ${summary.endDate}` : ''}
          </p>
        </div>
        <button onClick={download} disabled={downloading} className="btn btn-accent shrink-0 disabled:opacity-50">
          {downloading ? '⏳ Downloading…' : '📥 Excel'}
        </button>
      </div>
      {s.couldNotAssess > 0 && (
        <p className="text-xs text-amber-700">
          {s.couldNotAssess} evaluation{s.couldNotAssess === 1 ? '' : 's'} in scope had no answer detail ({cv.drafts} drafts) and couldn't be checked — see the “Could Not Assess” tab.
        </p>
      )}
      {s.reconcileMismatches > 0 && (
        <p className="text-xs text-amber-700">
          {s.reconcileMismatches} affected evaluation{s.reconcileMismatches === 1 ? '' : 's'} didn't recompute to ALIS's own care points — the weights may have been different when they were scored. See the Notes tab.
        </p>
      )}
    </div>
  );
}
