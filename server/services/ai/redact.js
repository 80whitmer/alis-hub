/**
 * The single gate for what task data may be sent to an outside AI service.
 * Allow-list, not block-list: only these fields leave the machine. Task
 * bodies/notes are deliberately never included (they can name residents).
 * Account-level facts only: title, due date, priority, company name.
 */
function redactTask(t) {
  return {
    id: String(t.id),
    title: String(t.subject || '').slice(0, 200),
    due: t.dueAt ? String(t.dueAt).slice(0, 10) : null,
    priority: t.priority === 'HIGH' ? 'HIGH' : 'normal',
    company: (t.companies && t.companies[0] && String(t.companies[0].name).slice(0, 100)) || null,
  };
}

module.exports = { redactTask };
