import { useState } from 'react';

/**
 * AI assistant for one account, shown in the Account Health drawer:
 *  - Account brief      — risks, opportunities, next steps
 *  - Triage tickets     — suggested priority/next step per open ticket; "Set priority"
 *                         writes ONLY hs_ticket_priority, and only on click
 *  - QBR / renewal prep — renewal risk, wins, concerns, asks, opening statement
 * Sends account-level facts only (no contacts or notes — see accountAi.js).
 */
const MODES = [
  { key: 'brief', label: 'Account brief', busy: 'Writing brief…' },
  { key: 'triage', label: 'Triage tickets', busy: 'Triaging…' },
  { key: 'talking-points', label: 'QBR / renewal prep', busy: 'Preparing…' },
];
const RISK_STYLE = { LOW: 'bg-green-50 border-green-300 text-green-700', MEDIUM: 'bg-amber-50 border-amber-300 text-amber-700', HIGH: 'bg-red-50 border-red-300 text-red-700' };

function toText(r) {
  const list = (title, items) => (items?.length ? `\n${title}\n${items.map((i) => `- ${typeof i === 'string' ? i : `${i.title}: ${i.detail}`}`).join('\n')}\n` : '');
  if (r.mode === 'brief') return `${r.headline}\n\n${r.health}\n${list('Risks', r.risks)}${list('Opportunities', r.opportunities)}${list('Next steps', r.nextSteps)}`;
  if (r.mode === 'talking-points') return `Renewal risk: ${r.renewalRisk} — ${r.riskRationale}\n\nOpening: ${r.openingStatement}\n${list('Wins', r.wins)}${list('Concerns', r.concerns)}${list('Asks', r.asks)}`;
  return '';
}

function Bullets({ title, items }) {
  if (!items?.length) return null;
  return (
    <div className="mb-3">
      <h4 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide mb-1">{title}</h4>
      <ul className="text-sm space-y-1 list-disc pl-5">
        {items.map((i, n) => <li key={n}>{typeof i === 'string' ? i : <><strong>{i.title}</strong> — {i.detail}</>}</li>)}
      </ul>
    </div>
  );
}

export default function AiAccountPanel({ account }) {
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState({}); // ticket id -> 'saving' | 'done' | error text

  const tickets = (account.serviceHealth?.ticketDates || []).filter((t) => t.isOpen);
  const ticketById = new Map(tickets.map((t) => [String(t.ticketId), t]));

  async function run(mode) {
    setBusy(mode); setError(''); setResult(null); setApplied({});
    try {
      const res = await fetch(`/api/ai/account/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setResult(data);
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  }

  async function setPriority(id, priority) {
    setApplied((a) => ({ ...a, [id]: 'saving' }));
    try {
      const res = await fetch(`/api/account-health/tickets/${id}/priority`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priority }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setApplied((a) => ({ ...a, [id]: 'done' }));
    } catch (e) { setApplied((a) => ({ ...a, [id]: e.message })); }
  }

  async function copy() {
    await navigator.clipboard.writeText(toText(result));
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="mb-6 border border-neutral-200 rounded-lg p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs text-neutral-500 uppercase tracking-wide">AI assistant</span>
        {MODES.map((m) => (
          <button key={m.key} type="button" disabled={!!busy || (m.key === 'triage' && tickets.length === 0)}
            className="px-2.5 py-1 rounded border border-neutral-300 hover:bg-neutral-100 disabled:opacity-50"
            title={m.key === 'triage' && tickets.length === 0 ? 'No open tickets' : undefined}
            onClick={() => run(m.key)}>{busy === m.key ? m.busy : m.label}</button>
        ))}
        {result && <button type="button" className="ml-auto text-xs text-neutral-500 hover:underline" onClick={() => setResult(null)}>Close</button>}
      </div>
      <p className="text-xs text-neutral-400 mt-1">Sends scores, dollar figures, deal names and open-ticket titles — no contacts or notes. Suggestions only.</p>
      {error && <div className="mt-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}

      {result?.mode === 'brief' && (
        <div className="mt-3">
          <p className="font-medium text-neutral-900 mb-1">{result.headline}</p>
          <p className="text-sm text-neutral-600 mb-3">{result.health}</p>
          <Bullets title="Risks" items={result.risks} />
          <Bullets title="Opportunities" items={result.opportunities} />
          <Bullets title="Next steps" items={result.nextSteps} />
          <button type="button" className="text-xs text-primary-600 hover:underline" onClick={copy}>{copied ? 'Copied' : 'Copy as text'}</button>
        </div>
      )}

      {result?.mode === 'talking-points' && (
        <div className="mt-3">
          <div className="flex items-center gap-2 mb-2">
            <span className={`text-xs font-semibold px-2 py-0.5 rounded border ${RISK_STYLE[result.renewalRisk] || ''}`}>{result.renewalRisk} renewal risk</span>
            <span className="text-sm text-neutral-600">{result.riskRationale}</span>
          </div>
          {result.openingStatement && <p className="text-sm italic text-neutral-700 mb-3">&ldquo;{result.openingStatement}&rdquo;</p>}
          <Bullets title="Wins to highlight" items={result.wins} />
          <Bullets title="Concerns to address" items={result.concerns} />
          <Bullets title="Asks" items={result.asks} />
          <button type="button" className="text-xs text-primary-600 hover:underline" onClick={copy}>{copied ? 'Copied' : 'Copy as text'}</button>
        </div>
      )}

      {result?.mode === 'triage' && (
        <div className="mt-3 space-y-2">
          {result.tickets.length === 0 && <p className="text-sm text-neutral-600">Nothing stood out in {result.analyzed} open ticket(s).</p>}
          {result.tickets.map((t) => {
            const src = ticketById.get(t.id);
            const state = applied[t.id];
            return (
              <div key={t.id} className="border border-neutral-100 rounded px-2 py-1.5 text-sm">
                <div className="flex items-start gap-2">
                  <span className="flex-1 min-w-0 font-medium text-neutral-900">
                    {src?.url ? <a href={src.url} target="_blank" rel="noopener noreferrer" className="text-cool-glacier hover:underline">{src.subject}</a> : (src?.subject || `Ticket ${t.id}`)}
                  </span>
                  <span className={`text-xs px-1.5 py-0.5 rounded border shrink-0 ${RISK_STYLE[t.priority] || ''}`}>{t.priority}</span>
                  {t.needsEscalation && <span className="text-xs px-1.5 py-0.5 rounded border border-red-300 bg-red-50 text-red-700 shrink-0">Escalate</span>}
                </div>
                <p className="text-xs text-neutral-500">{t.reason}</p>
                <p className="text-xs text-neutral-600">&#8627; {t.nextStep}{t.category && src?.category && t.category !== src.category ? <span className="text-amber-700"> · category looks like &ldquo;{t.category}&rdquo; (now &ldquo;{src.category}&rdquo;)</span> : null}</p>
                <div className="mt-1 text-xs">
                  {state === 'done' ? <span className="text-green-700">Priority set to {t.priority} in HubSpot</span> : (
                    <button type="button" disabled={state === 'saving'} className="px-1.5 py-0.5 rounded border border-neutral-300 hover:bg-neutral-100 disabled:opacity-50"
                      onClick={() => setPriority(t.id, t.priority)}>{state === 'saving' ? 'Saving…' : `Set priority to ${t.priority} in HubSpot`}</button>
                  )}
                  {state && state !== 'saving' && state !== 'done' && <span className="text-red-700 ml-2">{state}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
