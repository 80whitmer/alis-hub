/**
 * retMatcher.js — matches RET answer choices to rows of a "care item → target points" template BY NAME.
 *
 * Template row: { label, newPoints, oldPoints?, domain?, question? }
 *   label       the item's name as the customer's sheet spells it (matched to the answer's Need name / text)
 *   newPoints   the value to plug in (blank / 0 = "no target": keep the current value)
 *   oldPoints   optional — NOT the matching key; used only as a tie-breaker and to flag
 *               "the tool's current value differs from the sheet's current value"
 *   domain / question   optional scoping when the same label appears in several places
 *
 * Confidence tiers (applied by default: exact + strong; review/unmatched are reported, never written):
 *   exact     label equals the Need name or the answer text (normalized)
 *   strong    word-stem overlap ≥ STRONG and clearly ahead of the runner-up
 *   review    plausible but not trusted — listed for a human
 */

const STRONG = 85;
const REVIEW = 65;
const MARGIN = 5;

const STOP = new Set(['the', 'and', 'for', 'with', 'per', 'only', 'are', 'not', 'has', 'have', 'who', 'that', 'this', 'resident', 'residents']);

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const stems = (s) => new Set(norm(s).split(' ').filter((w) => w.length >= 2 && !STOP.has(w)).map((w) => w.slice(0, 6)));
/** Share of the LABEL's words that appear in the answer's words — a label with a word the answer lacks ("o2", "transportation") is not that item. */
const coverage = (label, hay) => { if (!label.size) return 0; let ov = 0; for (const x of label) if (hay.has(x)) ov++; return ov / label.size; };
const dice = (a, b) => {
  if (!a.size || !b.size) return 0;
  let ov = 0; for (const x of a) if (b.has(x)) ov++;
  return (2 * ov) / (a.size + b.size);
};
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

/** Score one template row against one RET answer: { score, method }. */
function score(row, ans, ctx) {
  const L = norm(row.label);
  if (!L) return { score: 0, method: 'none' };
  const names = [row.label, ...(Array.isArray(row.aliases) ? row.aliases : [])].map(norm).filter(Boolean);
  if (names.some((n) => n === norm(ans.need) || n === norm(ans.text))) return { score: 100, method: 'exact' };
  const ls = stems(row.label);
  const ns = stems(ans.need);
  const hs = new Set([...ns, ...stems(ans.text)]);
  const sNeed = 0.6 * dice(ls, ns) + 0.4 * coverage(ls, ns);
  const sAny = 0.9 * (0.6 * dice(ls, hs) + 0.4 * coverage(ls, hs));
  let s = Math.max(sNeed, sAny) * 100;
  // Light context: the question wording can confirm a label like "Smoking: …" or "Toileting: …".
  const qs = stems(ctx.question);
  let ctxHit = 0; for (const x of ls) if (qs.has(x)) ctxHit++;
  if (ls.size && ctxHit) s += Math.min(8, (ctxHit / ls.size) * 8);
  return { score: Math.min(99, s), method: 'name' };
}

/**
 * Decide the target for one answer.
 * Returns { action:'change'|'skip', newPoints?, confidence, method, label?, score?, note, flagged?, oldDiffers? }
 */
function matchAnswer(ans, rows, ctx = {}) {
  if (!(Number(ans.points) > 0)) return { action: 'skip', confidence: 'n/a', note: 'no points — stays at 0' };

  const scored = [];
  for (const row of rows) {
    if (row.domain && norm(row.domain) !== norm(ctx.domain)) continue;
    if (row.question && !norm(ctx.question).includes(norm(row.question))) continue;
    const sc = score(row, ans, ctx);
    if (sc.score <= 0) continue;
    let s = sc.score;
    if (row.oldPoints != null && row.oldPoints !== '' && same(row.oldPoints, ans.points)) s = Math.min(100, s + 15); // tie-breaker only
    scored.push({ row, s, method: sc.method });
  }
  scored.sort((a, b) => b.s - a.s);
  const best = scored[0];
  if (!best || best.s < REVIEW) return { action: 'skip', confidence: 'none', note: 'no matching item in the template', flagged: true };

  // Runner-up with a DIFFERENT target value makes it ambiguous (same-target duplicates are harmless).
  const rival = scored.slice(1).find((x) => x.s >= best.s - MARGIN && !same(x.row.newPoints, best.row.newPoints));
  const target = Number(best.row.newPoints);
  const hasTarget = Number.isFinite(target) && target > 0 && best.row.newPoints !== '' && best.row.newPoints != null;
  const oldDiffers = best.row.oldPoints != null && best.row.oldPoints !== '' && !same(best.row.oldPoints, ans.points);
  const info = { method: best.method, label: best.row.label, score: Math.round(best.s), oldDiffers };

  if (!hasTarget) return { action: 'skip', confidence: 'matched', ...info, note: `matched "${best.row.label}" but it has no target — keeping current value` };
  if (rival) return { action: 'skip', confidence: 'ambiguous', ...info, flagged: true, note: `ambiguous: "${best.row.label}" vs "${rival.row.label}" (${rival.row.newPoints})` };
  if (best.method === 'exact') return { action: 'change', newPoints: target, confidence: 'exact', ...info, note: `exact name match "${best.row.label}"${oldDiffers ? ` — note: sheet current ${best.row.oldPoints} ≠ tool current ${ans.points}` : ''}` };
  if (best.s >= STRONG) return { action: 'change', newPoints: target, confidence: 'strong', ...info, note: `name match "${best.row.label}" (${info.score}%)${oldDiffers ? ` — note: sheet current ${best.row.oldPoints} ≠ tool current ${ans.points}` : ''}` };
  return { action: 'skip', confidence: 'review', ...info, flagged: true, newPoints: target, note: `possible match "${best.row.label}" (${info.score}%) → ${target} — needs review, not applied` };
}

module.exports = { matchAnswer, score, STRONG, REVIEW, norm, stems };
