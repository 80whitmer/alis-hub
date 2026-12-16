---
name: job-payload
description: Build the "Advanced JSON" payload for any alis-hub job type, asking for whatever required fields are missing. Use when the user wants JSON to paste into New Job → Advanced, asks "what do you need to run <job>", or wants a job payload queued up/ready to submit.
---

# job-payload — queue up the Advanced JSON for an alis-hub job

The New Job page's Advanced mode takes a raw JSON payload. The shape for every job type lives in
`server/automation/templates.json` (`inputSchema`: properties, required, defaults, enums, examples).
This skill reads that file at run time, so it is always current — never hardcode field lists here.

Helper (run from the repo root):

```
node .claude/skills/job-payload/payload.js list
node .claude/skills/job-payload/payload.js describe <id>
node .claude/skills/job-payload/payload.js skeleton <id> key=value key2='["a","b"]'
node .claude/skills/job-payload/payload.js validate <id> <file>      # or - for stdin
```

## Workflow

1. **Pick the job type.** If the user didn't name one, run `list` and match on intent; if two fit, ask.
2. **Learn the fields:** `describe <id>`. Note REQUIRED fields, defaults, enums, and any description hints.
3. **Gather values** from what the user already said, attached files, the conversation, and project memory
   (e.g. a company's host/subdomain, tool names, previous payloads in `server/automation/data/<job>/`).
   Don't ask for anything you can read or infer. Never invent IDs, names, dates or credentials.
4. **Build the skeleton** with `skeleton <id> k=v …` — prefill everything known. It prints the payload and, on
   stderr, `MISSING required: …`.
5. **Prompt only for what's missing** — one short batched question listing just the missing required fields
   (with the schema's example for each). Optional fields: use the default and say so; don't ask.
6. **Validate** the final payload (`validate`) and fix problems before showing it.
7. **Hand it over** as one JSON code block ready to paste into New Job → Advanced, plus a one-line note of
   defaults you chose. Submit through the API (`POST /api/jobs/create` with `{templateId, label, payload}`)
   **only if the user asks**. Never submit a non-dry-run payload without explicit approval.

## Safety defaults

- Any job with a `dryRun` field: leave it `true` unless the user explicitly asks for a live run. If they do,
  confirm once what will change.
- Don't put passwords/tokens in payloads; jobs use the saved ALIS session.

## Known gotchas (verify against `describe` — the schema wins)

- `companyHost` is the **subdomain only** (`leisurecare`), not a full hostname. Using
  `leisurecare.alisonline.com` fails with a doubled domain.
- `ret-care-points`: `toolName` must be the exact name on Settings/Evaluations; `matchMode` defaults to
  `name`; `templateFile` is a file under `server/automation/data/ret-care-points/` (e.g.
  `leisurecare-aliases-template.json`); `createDraft` is only needed when the tool is published.
- Jobs that take lists (`communities`, `residents`, `incidentTypes`, …) are one row per item — ask for the
  list or a file to read it from rather than typing rows by hand.
