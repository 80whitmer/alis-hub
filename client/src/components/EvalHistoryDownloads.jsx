import { useEffect, useState } from 'react';

/**
 * Download card for a completed resident-evaluation-history job — one .xlsx
 * (see server/api/evalHistory.js). Shared by the Jobs drawer and the full job page.
 */
export default function EvalHistoryDownloads({ jobId }) {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    fetch(`/api/eval-history/${jobId}`)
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
      const res = await fetch(`/api/eval-history/${jobId}/download`);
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
  return (
    <div className="space-y-3">
      <div className="p-3 rounded border border-neutral-200 bg-white flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-primary-900">{summary.companyName}</p>
          <p className="text-xs text-neutral-500 mt-1">
            {s.evaluations} evaluations ({s.completed} completed, {s.drafts} draft) · {s.residents} residents
            ({s.residentsWithMultiple} with more than one) · {s.communities} communit{s.communities === 1 ? 'y' : 'ies'}
          </p>
          <p className="text-xs text-neutral-400 mt-1">Evaluations dated {summary.startDate} through {summary.endDate}</p>
        </div>
        <button onClick={download} disabled={downloading} className="btn btn-accent shrink-0 disabled:opacity-50">
          {downloading ? '⏳ Downloading…' : '📥 Excel'}
        </button>
      </div>
      <p className="text-xs text-neutral-400">
        Draft evaluations have no care points — ALIS only scores an evaluation once it is completed. See the workbook's Notes tab.
      </p>
    </div>
  );
}
