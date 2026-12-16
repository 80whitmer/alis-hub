/**
 * "How Aaron likes things captured", distilled from his running notes doc.
 * One shared block appended to every AI system prompt that writes something
 * he will read or file (tasks, notes, briefs), so the whole hub speaks the
 * same way. Also stampNote(), used when a note is saved to HubSpot.
 *
 * The patterns:
 *  - Organized by client, then by kind of work (Sales, Projects, Escalations, Cancellations/addendums, Admin).
 *  - Dated trail: every update is "MM/DD/YYYY – what happened", oldest to newest, so status reads as a story.
 *  - Source links beside the facts (HubSpot record, Gmail thread, Slack thread, Jira key) instead of retelling them.
 *  - Short, imperative, specific action items that name the client and the next physical step.
 *  - Honest uncertainty: "???" / "confirm that ..." rather than guessing; a question is a valid item.
 *  - Longer write-ups: TL;DR first, what's new since the last note, status/root cause, an Item | Owner | Status table, source links.
 *  - Context is an asset: capture the why (the rule, the decision, the precedent), not only the what.
 *  - Transformational over transactional: prefer the move that fixes the pattern (e.g. a config or process change) over a one-off reply, and say so.
 */
const CAPTURE_STYLE = `House style for anything you write for me:
- Group by client, then by kind of work (Sales, Projects, Escalations, Cancellations/addendums, Admin).
- Status is a dated trail, oldest first: "MM/DD/YYYY - what happened". Never rewrite history; add the next line.
- Cite sources by id or link when the facts contain one (HubSpot ticket/deal id, Jira key, Gmail/Slack thread). Do not invent links or ids.
- Action items: short, imperative, specific, naming the client and the next concrete step (e.g. "Resend Imagine eSign addendum to James"). One action per item.
- If something is unknown or unconfirmed, say so plainly ("confirm that this has been routed???") instead of guessing.
- Capture the why (the rule, decision or precedent), because context is an asset; when a repeatable fix beats a one-off answer, point at the fix.
- Long write-ups lead with a TL;DR, then what is new since the last update, current status, open items as Item | Owner | Status, then source links.
- No filler, no pleasantries.`;

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;

/** Prefix a note with "MM/DD/YYYY - " unless it already starts with a date. */
function stampNote(text, d) {
  const t = String(text || '').trim();
  if (/^\**\s*\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/.test(t)) return t;
  return `${stamp(d)} - ${t}`;
}

module.exports = { CAPTURE_STYLE, stampNote, stamp };
