/**
 * build-aliases.js — turns a dry-run report's unresolved answers (review / ambiguous / no-match) into
 * template aliases, conservatively:
 *
 *   An alias is added to a sheet row only when BOTH hold:
 *     1. the row matches the answer by name (word-stem score >= MIN_NAME), uniquely, and
 *     2. the row's target value equals what the draft currently holds for that answer
 *        (i.e. the sheet and the tool already agree — the alias just lets name matching see it).
 *   Everything else goes to the human-review list with the best candidate and why it was not trusted.
 *
 *   node build-aliases.js <report.json> [<template.json>] [outPrefix]
 * Writes <outPrefix>-template.json (template + aliases) and <outPrefix>-review.json.
 */
const fs = require('fs');
const path = require('path');
const { score, norm } = require(path.join(__dirname, '..', '..', 'retMatcher.js'));

const MIN_NAME = 50;
const MARGIN = 6;
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

const [, , reportFile, templateFile = path.join(__dirname, 'ret-care-points-payload.json'), prefix = path.join(__dirname, 'aliases')] = process.argv;
const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
const tpl = JSON.parse(fs.readFileSync(templateFile, 'utf8'));
const rows = tpl.rows.map((r) => ({ ...r, aliases: [...(r.aliases || [])] }));

const unresolved = (report.rows || []).filter((r) => ['review', 'ambiguous', 'no-match'].includes(r.attention));
// A need shared by answers holding different values must be aliased by the answer text, not the need.
const needValues = new Map();
for (const r of (report.rows || [])) if (r.need) needValues.set(r.need, new Set([...(needValues.get(r.need) || []), r.old]));

// Aliases a dry run showed pull a differently-valued answer onto the wrong row (shared need names).
const BLOCK = ['CPAP/BiPAP - Nurse Assistance', 'Coordination with Long term care insurance/agency'];
const added = [], review = [];
for (const r of unresolved) {
  const ans = { need: r.need, text: r.answer, points: r.old };
  const cands = rows
    .map((row) => ({ row, s: score(row, ans, { domain: r.domain, question: r.q }).score }))
    .filter((c) => c.s >= MIN_NAME)
    .sort((a, b) => b.s - a.s);
  const best = cands[0];
  const agree = cands.filter((c) => same(c.row.newPoints, r.old));
  const pick = agree[0];
  const shared = r.need && (needValues.get(r.need) || new Set()).size > 1;
  const aliasText = shared || !r.need ? r.answer : r.need;
  const base = { domain: r.domain, question: r.q, need: r.need, answer: r.answer, draftValue: r.old, attention: r.attention };

  if (pick && (agree.length === 1 || pick.s - agree[1].s >= MARGIN)) {
    if (!pick.row.aliases.includes(aliasText)) pick.row.aliases.push(aliasText);
    added.push({ ...base, sheetRow: pick.row.label, sheetTarget: pick.row.newPoints, nameScore: Math.round(pick.s), alias: aliasText });
  } else if (best) {
    review.push({ ...base, bestRow: best.row.label, bestTarget: best.row.newPoints, nameScore: Math.round(best.s),
      why: pick ? 'Several sheet rows fit equally well at the draft value — pick one.' : `Closest sheet row "${best.row.label}" targets ${best.row.newPoints}, but the draft holds ${r.old} — the sheet and tool disagree, or this is a different item.` });
  } else {
    review.push({ ...base, bestRow: '', bestTarget: '', nameScore: '', why: 'No sheet row resembles this item — add a row or leave it.' });
  }
}

for (const r of rows) r.aliases = r.aliases.filter((a) => !BLOCK.includes(a));
fs.writeFileSync(`${prefix}-template.json`, JSON.stringify({ ...tpl, rows }, null, 2));
fs.writeFileSync(`${prefix}-review.json`, JSON.stringify({ added, review }, null, 2));
const why = {};
for (const x of review) { const k = x.bestRow ? (x.why.startsWith('Several') ? 'several-fit' : 'value-disagree') : 'no-row'; why[k] = (why[k] || 0) + 1; }
console.log({ unresolved: unresolved.length, aliasesAdded: added.length, forHumanReview: review.length, ...why });
