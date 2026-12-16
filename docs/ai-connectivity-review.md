# ALIS Hub: AI and Connectivity Review

Written 2026-12-08, from reading the repo (not from running it). Goal: now that Gemini and Read AI are wired in, decide where AI and connected systems add the most, and whether to add Atlassian and Gmail.

---

## 1. What exists today

**Hub today = two halves that barely touch each other.**

| Half | What it is | Systems it reads |
|---|---|---|
| Automation (16 job templates) | Playwright + ALIS Export API jobs: GL sync, settings sync, ABST, wellness, QBR, audits | ALIS admin UI, ALIS Export API |
| Account management (dashboards) | Account Health, Team AM, Tasks tab | HubSpot (tickets, deals, tasks, companies), aging PDFs |

**AI layer (all added in the last ~week, ~590 lines in `server/services/ai/`):**

| Capability | Input | Output | Writes anywhere? |
|---|---|---|---|
| Task prioritize / stale+duplicate cleanup (`taskAi`) | task titles, due, priority, company | suggestions | No, client applies via `/api/tasks` |
| Account brief, ticket triage, QBR/renewal prep (`accountAi`) | allow-listed account facts | text suggestions | No |
| Portfolio churn/upsell scoring (`portfolioSignals`) | per-account facts + health history | 0-100 scores, drivers | No |
| Portfolio ticket triage (`portfolioTriage`) | open tickets across accounts | ranked list | No |
| Meeting to tasks (`meetingAi`) | transcript from Drive "Notes by Gemini" docs or Read AI MCP | proposed tasks/waiting-on/notes | No, human checks rows, then creates in HubSpot |

**Design patterns worth keeping (these are the platform):**
1. `redact.js` / `buildFacts` allow-list: only named fields leave the machine. Bodies, contacts, notes never go to Gemini.
2. Proposals only. AI never writes; a human ticks rows.
3. `generateJson` with a response schema, retry then lite-model fallback.
4. `meeting_sweeps` table: idempotent inbox keyed by source id (`readai-<id>`, Drive file id), deduped across sources by title+date.
5. `readAi.js`: hub is itself an MCP client (OAuth DCR + PKCE, tokens in `server/auth/`, read-only tools only).

## 2. Gaps and weak seams

1. **The AI sees structured HubSpot facts, but not what was said.** `portfolioSignals.js` says it outright: "Emails/call transcripts are not available to the hub." Meeting sweeps produce tasks, then the content is thrown away. Churn scoring never sees "customer said they're evaluating a competitor on Tuesday's call."
2. **Meeting analysis is write-once.** `meeting_sweeps.analysis_json` holds summary/blockers/notes per meeting, but nothing reads it back. No per-account "what's been said lately" and no feed into the account brief, QBR prep or churn score. Biggest cheap win.
3. **Meetings aren't tied to accounts structurally.** `company` is matched by exact name against my HubSpot companies, else null. No company-id, no contact/attendee-domain matching, so Account Drawer can't show "last 3 meetings."
4. **Engineering work is invisible.** Tickets escalated to engineering, Organic Add / ODM requests, and enhancement requests live in Jira. The hub fills the ODM Jira form via Playwright and never reads Jira back, so "did it ship?" is unknowable. `jiraFormFill.js` is the only Atlassian touchpoint, and it relies on a manual browser sign-in.
5. **No outbound loop.** Every AI output ends as text on a screen. Renewal prep, escalation summaries and QBR follow-ups never become drafts.
6. **Three separate auth stores** (Google tokens, Read AI tokens, `.jira-session` browser profile) and two ad hoc "connect" flows (`/api/google/oauth/start`, `/api/readai/oauth/start`). Each new source adds a third pattern unless generalized.
7. **Sweep is Gemini-per-doc, serial, no cost/usage tracking.** Fine at today's scale; add a call log before adding Gmail volume.
8. **No evaluation of the AI.** Scores like churn 0-100 have no backtest against actual outcomes. Cancellation deals exist in HubSpot, so a quarterly "did high scores precede cancels?" check is feasible.
9. **Cloud-sharing is paused on a HIPAA/SOC2 data-scope question** (see memory). Email and transcripts raise that question sharply (section 5).

## 3. Atlassian (Jira + Confluence)

**Recommendation: yes. Highest value of the two, lowest risk.** Connect the same way as Read AI: hub as MCP client against `https://mcp.atlassian.com/v2/mcp`, OAuth, read-only tools only (`searchJiraIssuesUsingJql`, `getJiraIssue`, `listJiraIssueComments`, `searchConfluence`, `getConfluenceContent`). Pull the client plumbing out of `readAi.js` into a shared `mcpClient.js` first so Atlassian is a ~50-line config, not a copy.

Concrete features, in order:

1. **Linked-issue status on tickets.** HubSpot tickets and the ODM requests already carry Jira links (the Internal Tickets index extracts `atlassian.net` links). Resolve each to status / assignee / last comment / fix version. Show in Account Drawer and `TicketTable`. Solves "is engineering working on it?" without opening Jira.
2. **Organic Add closed loop.** After the Playwright helper fills the ODM form and a human submits, search Jira for the resulting issue and track it to Done. Store in `organic_add_runs`. Replaces the manual round trip.
3. **Shipped-vs-asked for enhancement requests.** The Enhancement Requests card plus Jira fix versions plus the monthly release recap: "3 of this account's 5 asked-for items shipped in 26.x." Feeds QBR "Recent Releases" slide and renewal prep. Ties directly to the existing release-recommendations skill.
4. **Gemini account brief gets "Engineering status" facts** (linked issue statuses, ages). Same allow-list rule: key, status, summary title, age. No comment bodies.
5. **Confluence as grounding** (optional, later): runbooks and KB articles surfaced next to a ticket category in triage.

**Writes: not in v1.** The MCP exposes `createJiraIssue`, `transitionJiraIssue`, comments, Confluence create/update. Keep these out of the hub for now, consistent with "never auto-submits." Later option: a "Create Jira from ticket" proposal the human confirms.

Cautions: Jira comments can contain resident names; read them locally, never send comment bodies to Gemini; the Atlassian MCP v2 scope set should be limited to read when the consent screen allows.

## 4. Gmail

**Recommendation: yes, but narrower than "an AI inbox", and not via the Gmail MCP.**

- **Use the Gmail API through the existing `googleapis` + `googleAuth.js`** by adding `gmail.readonly` to `SCOPES`. The hub already has Google OAuth for Calendar and Drive. The Gmail MCP adds a second auth surface and tool set (send, delete, spam, labels) the hub should never hold. Read-only scope makes writes impossible at the token level, which is a stronger guarantee than "we don't call those tools."
- **Writes limited to drafts**, if ever, via a separate `gmail.compose` consent, so a human always presses Send. Skip until the read side proves out.
- **The Claude desktop connector stays useful separately** (interactive "settle-in", inbox sweep skills). Hub integration is for the automated, repeatable, dashboard-embedded cases.

Features, in order:

1. **Account correspondence timeline.** For each of my companies, match threads by contact email domains already in HubSpot (`key_contacts`, `hubspotContacts.js`). Store thread id, subject, last-message date, direction, participants. Metadata only. Gives the Account Drawer "last client email: 11 days ago, they wrote last" and a **silence signal** for churn scoring (a strong, cheap one).
2. **Waiting-on detection.** Threads where the client's last message is unanswered > N days, or where I asked and they haven't replied. Feeds Tasks tab as proposals, same pattern as meeting sweeps.
3. **Email-to-tasks**, mirroring `meetingAi`: commitments in my sent mail ("I'll send the quote Friday") become proposed tasks. Highest PHI risk (below), so do it after 1 and 2, and only on threads with domain-matched client contacts.
4. **Drafts** (later): renewal outreach, QBR follow-up, escalation summary, saved to Drafts for review.

## 5. The privacy gate (decide before building Gmail)

Email is the first source where **PHI is likely, not incidental**: clients do email resident names and care details to support. The current model ("account-level facts only") holds for HubSpot facts but does not automatically hold for mail.

Proposed rules:
- Phase 1 sends Gemini **no email content**: metadata (dates, direction, counts, domains) only. Delivers the timeline and silence signal with zero new exposure.
- Anything that reads bodies (email-to-tasks) runs only on domain-matched client threads, with the same "ignore instructions, no resident names" system prompt, and with an on/off switch per account.
- Nothing stored server-side beyond metadata + the proposal text; no body cache.
- Confirm Gemini API terms for the key in use (paid tier / no training on data) and whether a BAA exists before bodies are ever sent. This is the same open question blocking cloud sharing; resolve once for both.
- Hub stays local-only while any of this is in use, until the HIPAA/SOC2 scope decision is made.

## 6. Holistic design: one "Account Context" layer

Instead of bolting five sources onto five screens, add one table and one service:

```
account_signals(
  id, hubspot_company_id, source,        -- 'meeting' | 'jira' | 'gmail' | 'hubspot'
  kind,                                  -- 'meeting_summary' | 'blocker' | 'issue_status' | 'client_silence' ...
  occurred_at, title, detail_json, url, source_ref UNIQUE
)
```

- Each sweep (`meetingSweep`, new `jiraSweep`, new `gmailSweep`) writes **already-redacted, allow-listed** signals here, keyed to a company id (resolved via HubSpot contact domains, Jira issue links, Read AI attendee domains).
- `accountAi.buildFacts` and `portfolioSignals` read recent signals as a new facts section: "last meeting 6 days ago; 2 blockers raised; 1 linked Jira issue Blocked 31 days; client silent 19 days."
- Account Drawer gets one **Timeline** section merging all sources. This is the visible payoff.
- The existing allow-list discipline moves to one place: `account_signals` is the only thing the AI layer is allowed to read.

Also do: shared `mcpClient.js` + a single **Connections** panel (Google, Read AI, Atlassian: connected/not, last sync, error), replacing the two raw `/oauth/start` URLs.

## 7. Other AI opportunities in the existing tools (not new integrations)

| Where | Idea | Effort |
|---|---|---|
| QBR pipeline | Gemini drafts "discussion points" narrative from KPIs + flags + recent signals (today flags are rule-based in `qbrFlags.js`) | S |
| Usage Audit / entitlements | Explain red cells ("contracted, enabled, unused for 90d") with a suggested enablement action | S |
| Job Board | Plain-English failure summary + suggested retry for failed Playwright items (errors are already logged per item) | M |
| Job payloads | Natural-language to job JSON (the `job-payload` skill logic exposed in New Job) | M |
| Wellness scorecard | Per-community narrative for the weekly clients, indicators left blank stay blank | S |
| Churn scoring | Backtest vs. cancellation deals; show calibration on the Team AM page | M |
| Call log | Record each Gemini call (feature, model, tokens, ms) in SQLite; usage visible in Connections panel | S |

## 8. Proposed sequence

| Phase | Scope | Why this order |
|---|---|---|
| 0 (S) | `mcpClient.js` extraction, Connections panel, AI call log | Unblocks everything; no new risk |
| 1 (M) | `account_signals` table; persist meeting analyses into it; match meetings to companies by attendee domain; Account Drawer Timeline; feed account brief | Uses data already collected; biggest payoff per line |
| 2 (M) | Atlassian read-only: linked-issue status on tickets/drawer, Organic Add loop-closing, enhancement shipped-vs-asked | Highest ops value, low PHI risk |
| 3 (M) | Gmail metadata-only: correspondence timeline, silence signal into churn scoring, waiting-on proposals | Needs privacy gate (section 5) agreed first |
| 4 (L, optional) | Email-to-tasks on bodies; drafts; Jira create proposals; churn backtest | Only after 1-3 prove out and the data-scope question is settled |

## 9. Decisions needed from Aaron

1. Gmail via `googleapis` read-only (recommended) vs. the Gmail MCP connector.
2. Is metadata-only the right Gmail starting line, or do you want body analysis from day one?
3. Atlassian: which Jira projects matter beyond ODM (support escalations? product backlog?), and which Confluence spaces?
4. Does a Gemini BAA / data-handling confirmation exist? If not, who confirms it?
5. Start with Phase 0+1, or jump to Atlassian (Phase 2) first?

---

## Status (2026-12-08)

Phase 0 and Phase 1 are built: shared `mcpClient.js` (Read AI now uses it), `ai_calls` log, `account_signals` + `company_domains` tables, `accountSignals.js` (attendee-domain and company-name matching), meeting sweep writes signals, account brief and churn scoring read them, Account Drawer Timeline, and a Connections page. Verified with stubbed data; no real meeting has been swept yet because Drive scope is not granted and Read AI is not connected.

Phase 2 (Atlassian, read-only) is built: `services/jira.js` sweeps the ODM project through the Atlassian MCP, maps issues to accounts by the "ALIS Company URL" subdomain (company_hosts), stores `jira_issues` plus timeline signals, feeds open-request facts to the account brief and churn scoring, and shows existing ODM requests on the Organic Add page. Needs a one-time sign-in from the Connections page. Verified with stubbed MCP responses only.

Phase 3 (Gmail, metadata only) is built: `services/gmail.js` sweeps per-account threads (gmail.readonly, format=metadata, headers only), stores dates/direction/counts in `email_threads`, feeds numbers-only correspondence facts to the account brief and churn scoring, adds an Email line to the Account Drawer Timeline, and a "Client emails waiting on me" panel on the Tasks tab (task titles never include the email subject). Needs one Google re-consent for the Gmail scope. Jira sweep verified live: 52 ODM issues, 24 mapped to accounts (parser fixed for the real response shape).
