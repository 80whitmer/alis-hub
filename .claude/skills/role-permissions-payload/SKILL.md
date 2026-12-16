---
name: role-permissions-payload
description: Queue up the Advanced JSON for the alis-hub "role-permissions" job (add/remove permissions on a company's roles in ALIS Admin). Use when the user gives a company, which roles to change, and which permissions to add or remove — e.g. "remove View AI Summaries from all Leisure Care roles except Company Administrator".
---

# role-permissions-payload — JSON for the Role Permissions job

The job opens each role's Edit page on admin.alisonline.com (Customers → Manage Company Roles), ticks/unticks the
named permissions, and saves. This skill turns "company + roles + permissions + add/remove" into the payload to
paste into **New Job → Role Permissions (Admin) → Advanced JSON** (the form also has Download Template / upload).

Schema source of truth: `server/automation/templates.json` (id `role-permissions`). Check it with:

```
node .claude/skills/job-payload/payload.js describe role-permissions
node .claude/skills/job-payload/payload.js validate role-permissions <file>
```

## Inputs to collect (ask only for what's missing)

1. **Company** → `companyId` = the number in `admin.alisonline.com/Customers/Roles/<id>` (Leisure Care = 634).
   Look it up in the company directory (`alisAdminCompanyId`, from admin Customers › Companies) if only a name was
   given. Never guess an ID. Put the friendly name in `companyName`.
2. **Roles** — one of: every role (`"role": "*"`, optionally with `exceptRoles`), or specific role names. Role names
   must match Manage Company Roles; ALIS prefixes many with a sort number ("1 ED") and the leading "1 " is optional.
   "Company admins" means the role **Company Administrator** — not Community Administrator; if the user's wording
   could mean either, ask.
3. **Permissions** — exact name as shown on the Edit Role page (e.g. `View AI Summaries`), and the **action**:
   `remove` (untick) or `add` (tick). Permission names are matched exactly (case-insensitive); a typo is reported with
   "did you mean" suggestions at run time rather than guessed.

## Payload shape

```json
{
  "companyId": 634,
  "companyName": "Leisure Care LLC",
  "dryRun": true,
  "changes": [
    { "role": "*", "exceptRoles": "Company Administrator", "permission": "View AI Summaries", "action": "remove" }
  ]
}
```

- One object per rule. A role can appear in several rules (different permissions); the same role + permission with
  both add and remove is rejected.
- `exceptRoles`: comma-separated string (or array) — skip those roles for that rule.
- Mixed rules are fine, e.g. remove X from `*` except Company Administrator, plus add Y to just `Nurse`.

## Hand-off rules

- Leave `dryRun: true` unless the user explicitly asks for a live run. Dry run makes the clicks on every role and
  reports `would-change` / `no-change` / `needs-review`, but never saves. Recommend it first, then flip to `false`.
- Output one JSON code block, plus one line on defaults chosen and which roles are excluded.
- Don't submit the job unless asked (`POST /api/jobs/create` with `{templateId: "role-permissions", label, payload}`).
- Disabled roles are not touched. If ALIS flips extra permissions as a side effect of a change (prerequisite
  cascade), that role is not saved and shows `needs-review`.
