/**
 * "Communities to Discuss": turns community rankings into a conversation.
 * For the lowest-ranked communities, names the specific KPI(s) dragging them
 * down, the number behind it, a question to open the conversation, and the
 * ALIS capability that addresses it (Aaron, Dec 2026: any chance to turn the
 * numbers into a productive QBR conversation is gold).
 *
 * Two entry points because the two reports have different data:
 *   - qbrCommunityFocus: from the QBR's normalized KPI snapshot (quarterly)
 *   - wellnessCommunityFocus: from the Weekly Wellness Scorecard's per-
 *     community sub-scores (weekly)
 *
 * Prompts are phrased as questions on purpose. Whether a client is actually
 * under-using a module is often unknowable from our data (see the
 * entitlement-vs-usage notes), so the numbers raise the question and the
 * client answers it. No em dashes in any copy here (ALIS brand rule).
 */

const AREAS = {
  safety: {
    label: 'Safety',
    prompt: 'Are falls and hospital visits being reviewed by resident, shift, and time of day, or one incident at a time?',
    alisFit: 'Incident reporting and trend review',
  },
  documentation: {
    label: 'Incident Documentation',
    prompt: 'Who owns closing out incident forms and follow-up tasks, and how do they know what is still open?',
    alisFit: 'Incident forms, interventions, and open-item tracking',
  },
  medication: {
    label: 'Medication',
    prompt: 'Are these exceptions a process gap or a staffing gap, and is anyone reviewing them weekly?',
    alisFit: 'eMAR and medication exception reporting',
  },
  carePlanning: {
    label: 'Evaluations',
    prompt: 'Are evaluations scheduled ahead of time or done reactively? Evaluations drive level of care, which drives staffing and billing.',
    alisFit: 'Evaluation scheduling and level-of-care workflow',
  },
  occupancy: {
    label: 'Occupancy',
    prompt: 'Is this a move-in pipeline issue or a retention issue?',
    alisFit: 'Move-in and move-out reporting and length of stay',
  },
  dso: {
    label: 'Collections (DSO)',
    prompt: 'Where are balances stalling: invoicing, payor follow-up, or resident billing setup?',
    alisFit: 'Billing, invoicing, and outstanding invoice reporting',
  },
};

const pct = (n) => (n == null ? '-' : `${Math.round(n * 100)}%`);

/** Keeps each community's strongest 2 issues, ranks communities by total severity, returns the worst `max` that have any. */
function finalize(byCommunity, max) {
  return Array.from(byCommunity.values())
    .map((c) => {
      const issues = c.issues.sort((a, b) => b.severity - a.severity).slice(0, 2);
      return { ...c, issues, totalSeverity: c.issues.reduce((s, i) => s + i.severity, 0) };
    })
    .filter((c) => c.issues.length > 0)
    .sort((a, b) => b.totalSeverity - a.totalSeverity)
    .slice(0, max);
}

function makeIssue(area, severity, headline) {
  const a = AREAS[area];
  return { area, label: a.label, severity, headline, prompt: a.prompt, alisFit: a.alisFit };
}

/**
 * QBR version. Thresholds mirror the existing qbrFlags.js ones where there is
 * one (evaluations: >= 25% needing attention, >= 5 residents) and use a
 * minimum-sample guard everywhere so a tiny community cannot top the list
 * off one resident or one incident.
 */
function qbrCommunityFocus(normalized, { communities = [], includeBilling = true, max = 3 } = {}) {
  const nameById = new Map(communities.map((c) => [String(c.communityId), c.name]));
  const byCommunity = new Map();
  const get = (id, fallbackName) => {
    const key = String(id);
    if (!byCommunity.has(key)) {
      byCommunity.set(key, { communityId: key, name: nameById.get(key) || fallbackName || `Community ${key}`, issues: [] });
    }
    return byCommunity.get(key);
  };

  const occ = normalized?.occupancy;
  if (occ?.hasOccupancyData && occ.pct != null) {
    for (const c of occ.byCommunity || []) {
      if (c.pct == null || c.total < 5) continue;
      const gap = occ.pct - c.pct;
      if (gap >= 0.08) {
        get(c.communityId).issues.push(makeIssue('occupancy', gap / 0.08, `${pct(c.pct)} occupied, ${Math.round(gap * 100)} points below the portfolio (${pct(occ.pct)})`));
      }
    }
  }

  const evals = normalized?.careLevelEvaluations;
  if (evals?.hasEvaluationData) {
    for (const c of evals.byCommunity || []) {
      if (c.pctNeedsAttention != null && c.pctNeedsAttention >= 0.25 && c.totalResidents >= 5) {
        get(c.communityId, c.name).issues.push(makeIssue('carePlanning', c.pctNeedsAttention / 0.25, `${c.needsAttention} of ${c.totalResidents} residents (${pct(c.pctNeedsAttention)}) have an evaluation that is expired, incomplete, or missing`));
      }
    }
  }

  const docs = normalized?.incidentCompletion;
  if (docs?.hasData) {
    for (const c of docs.byCommunity || []) {
      if (c.total >= 3 && c.pctComplete != null && c.pctComplete < 0.7) {
        get(c.communityId, c.name).issues.push(makeIssue('documentation', (1 - c.pctComplete) / 0.3, `${c.openItemCount} of ${c.total} incident reports still have open forms or tasks (${pct(c.pctComplete)} complete)`));
      }
    }
  }

  const dso = normalized?.dso;
  if (includeBilling && dso?.hasBillingData) {
    for (const c of dso.byCommunity || []) {
      if (c.dsoDays != null && c.band === 'red') {
        get(c.communityId, c.name).issues.push(makeIssue('dso', c.dsoDays / 30, `${Math.round(c.dsoDays)} days sales outstanding (11 days or less is healthy)`));
      }
    }
  }

  return finalize(byCommunity, max);
}

/**
 * Wellness version: the lowest-scoring communities (score under 80, i.e.
 * below "Healthy") with their two weakest sub-scores (under 85). The
 * sub-scores already exist on each communityHealth entry; this just names
 * them, attaches the number behind each, and adds the prompt.
 */
function wellnessCommunityFocus(communityHealth = [], { portfolioOccupancyPct = null, max = 3 } = {}) {
  const detail = (c, key) => {
    switch (key) {
      case 'safety': return `${c.fallsTotal ?? 0} falls and ${c.hospitalTotal ?? 0} hospital/ER visits this week`;
      case 'documentation': return c.incidentTotal ? `${c.openDocsTotal ?? 0} of ${c.incidentTotal} incident reports still missing forms or interventions` : 'Incident documentation is behind';
      case 'medication': return `${c.medExceptionsTotal ?? 0} medication exceptions this week${c.census ? ` on a census of ${c.census}` : ''}`;
      case 'carePlanning': return `${c.evaluationsOverdueTotal ?? 0} overdue evaluations${c.census ? ` on a census of ${c.census}` : ''}`;
      case 'occupancy': return c.occupancyPct != null ? `${pct(c.occupancyPct)} occupied${portfolioOccupancyPct != null ? ` vs ${pct(portfolioOccupancyPct)} for the portfolio` : ''}` : 'Occupancy below the portfolio average';
      default: return '';
    }
  };

  return communityHealth
    .filter((c) => c.score != null && c.score < 80 && c.subScores)
    .sort((a, b) => a.score - b.score)
    .slice(0, max)
    .map((c) => {
      const issues = Object.entries(c.subScores)
        .filter(([key, v]) => v != null && v < 85 && AREAS[key])
        .sort((a, b) => a[1] - b[1])
        .slice(0, 2)
        .map(([key, v]) => ({ ...makeIssue(key, 100 - v, detail(c, key)), subScore: v }));
      return { communityId: String(c.communityId), name: c.name, score: c.score, band: c.band, issues };
    })
    .filter((c) => c.issues.length > 0);
}

module.exports = { AREAS, qbrCommunityFocus, wellnessCommunityFocus };
