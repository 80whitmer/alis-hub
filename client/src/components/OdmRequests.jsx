import { useEffect, useState } from 'react';

/**
 * Jira ODM requests already on file for a client's ALIS subdomain, with their
 * current status. Read-only (the hub never writes to Jira). Shown on the
 * Organic Add page so you can see whether a request is already open before
 * submitting another, and follow it to done afterwards.
 */
export function hostOf(companyUrl) {
  const m = /([a-z0-9-]+)\.alisonline\.com/i.exec(String(companyUrl || ''));
  return m ? m[1].toLowerCase() : null;
}

const DONE = 'done';

export default function OdmRequests({ companyUrl }) {
  const host = hostOf(companyUrl);
  const [issues, setIssues] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setIssues(null);
    if (!host) return undefined;
    fetch(`/api/atlassian/issues?host=${encodeURIComponent(host)}`)
      .then((r) => (r.ok ? r.json() : { issues: [] }))
      .then((d) => { if (!cancelled) setIssues(d.issues || []); })
      .catch(() => { if (!cancelled) setIssues([]); });
    return () => { cancelled = true; };
  }, [host]);

  if (!host || issues == null) return null;

  return (
    <section className="border border-neutral-200 rounded-lg bg-white p-3" aria-label="Existing ODM requests">
      <h3 className="text-xs font-semibold text-neutral-500 uppercase tracking-wide mb-2">ODM requests already on file for {host}.alisonline.com</h3>
      {!issues.length ? (
        <p className="text-sm text-neutral-500">None found in the last sweep. (Requires the Atlassian connection on the Connections page.)</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {issues.map((i) => (
            <li key={i.key} className="flex items-baseline gap-2">
              <a href={i.url} target="_blank" rel="noreferrer" className="font-medium text-primary-600 hover:underline shrink-0">{i.key}</a>
              <span className="truncate">{i.summary}</span>
              <span className={`ml-auto shrink-0 text-xs px-1.5 py-0.5 rounded border ${i.statusCategory === DONE ? 'bg-green-50 border-green-300 text-green-700' : 'bg-amber-50 border-amber-300 text-amber-700'}`}>{i.status}</span>
              <span className="shrink-0 text-xs text-neutral-400">{i.assignee || 'unassigned'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
