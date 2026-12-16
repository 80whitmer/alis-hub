const express  = require('express');
const router   = express.Router();
const { v4: uuidv4 } = require('uuid');
const { createJob, getJob, listJobs, deleteJob, cancelJob, pauseJob, resumeJob, getGLSyncDetails } = require('../db/database');
const { loadTemplates, getTemplate } = require('../automation/templates-loader');
const { runTemplateJob } = require('../automation/jobs');
const { normalizePayers, glItemKey } = require('../automation/playwright/billingPage');

// ═══════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════

/**
 * Extract company/community name from a URL
 * Example: "https://surpass.alisonline.com/Settings/..." → "Surpass"
 */
function extractCompanyNameFromUrl(url) {
  if (!url) return null;
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname;
    // Extract subdomain (first part before the dot)
    const parts = hostname.split('.');
    if (parts.length > 0) {
      const subdomain = parts[0];
      // Capitalize first letter
      return subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
    }
  } catch (err) {
    // Invalid URL, return null
  }
  return null;
}

/**
 * Enhance job label with company and community name if available
 * Example: "Sync GL Accounts" + "Surpass" + "Aaron's Assisted Living" → "Sync GL Accounts - Surpass - Aaron's Assisted Living"
 */
function enhanceLabelWithCompanyName(label, payload) {
  let companyName = null;

  // Try to extract from billingSettingsUrl (for sync-gl-accounts)
  if (payload.billingSettingsUrl) {
    companyName = extractCompanyNameFromUrl(payload.billingSettingsUrl);
  }

  // Try to extract from companyUrl (for create-communities)
  if (!companyName && payload.companyUrl) {
    companyName = extractCompanyNameFromUrl(payload.companyUrl);
  }

  // kpi-export supplies the company name directly, no URL to parse
  if (!companyName && payload.companyName) {
    companyName = payload.companyName;
  }

  // Build enhanced label
  let enhancedLabel = label;

  // Append company name if found and not already in label
  if (companyName && !enhancedLabel.includes(companyName)) {
    enhancedLabel = `${enhancedLabel} - ${companyName}`;
  }

  // Multi-community sync-gl-accounts: take the company from the first community's URL
  if (!companyName && Array.isArray(payload.communities) && payload.communities[0]?.billingSettingsUrl) {
    companyName = extractCompanyNameFromUrl(payload.communities[0].billingSettingsUrl);
  }

  // Append community name if available (for sync-gl-accounts)
  if (payload.communityName && !enhancedLabel.includes(payload.communityName)) {
    enhancedLabel = `${enhancedLabel} - ${payload.communityName}`;
  }

  return enhancedLabel;
}

// ═══════════════════════════════════════════════════════════════════
// ROUTES — More specific routes BEFORE generic :id routes
// ═══════════════════════════════════════════════════════════════════

// GET /api/jobs/templates — list all available job templates
router.get('/templates', (req, res) => {
  try {
    const templates = loadTemplates();
    // Return just metadata, not full schema
    const metadata = templates.map(t => ({
      id: t.id,
      name: t.name,
      description: t.description,
      category: t.category,
      icon: t.icon,
    }));
    res.json(metadata);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/jobs/templates/:id — get specific template with schema
router.get('/templates/:id', (req, res) => {
  try {
    const template = getTemplate(req.params.id);
    if (!template) {
      return res.status(404).json({ error: `Template '${req.params.id}' not found` });
    }
    res.json(template);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/jobs/create — create job from any template
// Body: { templateId: string, label?: string, payload: {...} }
router.post('/create', (req, res) => {
  try {
    const { templateId, label, payload } = req.body;

    if (!templateId || !payload) {
      return res.status(400).json({ error: 'templateId and payload are required' });
    }

    let template;
    try {
      template = getTemplate(templateId);
    } catch (err) {
      return res.status(404).json({ error: `Template '${templateId}' not found` });
    }

    const id = uuidv4();

    // Determine item count and extract items array (varies by template)
    let itemCount = 1;
    let itemsToTrack = [];
    if (templateId === 'resident-move-out') {
      // One row per resident; the job syncs them itself once it validates the payload.
      itemCount = (payload.residents || []).length;
      itemsToTrack = (payload.residents || []).filter((r) => r?.name);
    } else if (templateId === 'il-incident-types') {
      // One row per incident type; `communities` here is the shared association
      // list (strings), not a unit of work, so don't let the generic branch count it.
      itemCount = (payload.incidentTypes || []).length;
      itemsToTrack = (payload.incidentTypes || []).filter((t) => t?.name);
    } else if (templateId === 'account-gl-sync') {
      // Unit of work is community x bucket; the job calls syncJobItems itself.
      itemCount = 0;
    } else if (templateId === 'alert-subscriptions') {
      // Unit of work is person × community; the job validates the payload and
      // calls syncJobItems itself, so don't pre-count anything here.
      itemCount = 0;
    } else if (templateId === 'care-item-assistance-level' || templateId === 'care-item-reporting-label') {
      // This template's real unit of work is communities × items (one row
      // per care item PER community), resolved inside the job itself
      // (which may auto-discover communities from the host, so even a
      // non-empty payload.communities here isn't the final list) — the job
      // calls syncJobItems immediately to backfill the correct total and
      // per-pair item names. Falling through to the communities/items
      // branches below would both undercount (communities.length alone)
      // and leave those wrong rows stuck at "pending" forever alongside
      // the correct ones once syncJobItems adds them.
      itemCount = 0;
    } else if (templateId === 'sync-gl-accounts' && Array.isArray(payload.communities) && payload.communities.length) {
      // Multi-community: one row per community x payer x item, keyed "Community - item[ [Payer]]".
      const nameCount = {};
      payload.communities.forEach((c) => { const n = c.communityName || c.name; nameCount[n] = (nameCount[n] || 0) + 1; });
      itemsToTrack = payload.communities.flatMap((c) => {
        const cname = c.communityName || c.name;
        const payers = normalizePayers(c.payers ?? payload.payers);
        return payers.flatMap((p) =>
          (c.items || []).map((i) => {
            const base = glItemKey(i.name, p, payers);
            const tagged = nameCount[cname] > 1 && payers.length === 1 ? `${base} [${p}]` : base;
            return { ...i, name: `${cname} - ${tagged}` };
          })
        );
      });
      itemCount = itemsToTrack.length;
    } else if (payload.communities) {
      itemCount = payload.communities.length;
      // A community given by ID only has no name to track yet — the job
      // handler backfills its item (via syncJobItems) once it knows the label,
      // rather than leaving a nameless row stuck at pending.
      itemsToTrack = payload.communities.filter((c) => c?.name);
    } else if (templateId === 'sync-gl-accounts' && Array.isArray(payload.items)) {
      // One row per item x payer tab (plain item name when only one payer).
      const payers = normalizePayers(payload.payers);
      itemsToTrack = payers.flatMap((p) =>
        payload.items.map((i) => ({ ...i, name: glItemKey(i.name, p, payers) }))
      );
      itemCount = itemsToTrack.length;
    } else if (payload.items) {
      itemCount = payload.items.length;
      itemsToTrack = payload.items;
    }

    // Enhance label with company name from URL if available
    let finalLabel = label || template.name;
    finalLabel = enhanceLabelWithCompanyName(finalLabel, payload);

    createJob({
      id,
      type: templateId,
      label: finalLabel,
      payload,
      total: itemCount,
      items: itemsToTrack,
    });

    // Kick off async — don't await
    runTemplateJob(id, template, payload).catch(err => {
      console.error(`[job:${id}] Unhandled error:`, err.message);
    });

    res.status(202).json({ id });
  } catch (err) {
    console.error('[jobs POST /create] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/jobs/create-communities — Legacy support
router.post('/create-communities', (req, res) => {
  const { label, companyUrl, communities } = req.body;

  if (!companyUrl || !Array.isArray(communities) || communities.length === 0) {
    return res.status(400).json({ error: 'companyUrl and communities[] are required' });
  }

  const id = uuidv4();
  const payload = { companyUrl, communities };

  // Enhance label with company name from URL if available
  let finalLabel = label || `Create ${communities.length} communities`;
  finalLabel = enhanceLabelWithCompanyName(finalLabel, payload);

  createJob({
    id,
    type: 'create-communities',
    label: finalLabel,
    payload,
    total: communities.length,
    items: communities,
  });

  // Kick off async
  const template = getTemplate('create-communities');
  runTemplateJob(id, template, { companyUrl, communities }).catch(err => {
    console.error(`[job:${id}] Unhandled error:`, err.message);
  });

  res.status(202).json({ id });
});

// ═══════════════════════════════════════════════════════════════════
// GENERIC ROUTES — Less specific routes AFTER specific ones
// ═══════════════════════════════════════════════════════════════════

// GET /api/jobs — list all jobs
router.get('/', (req, res) => {
  res.json(listJobs());
});

// GET /api/jobs/:id — get job detail + items
router.get('/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found' });
  res.json(job);
});

// GET /api/jobs/:id/gl-details — get GL sync details for a job
router.get('/:id/gl-details', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (job.type !== 'sync-gl-accounts') {
      return res.status(400).json({ error: 'GL sync details only available for sync-gl-accounts jobs' });
    }

    const details = getGLSyncDetails(req.params.id);
    res.json({ jobId: req.params.id, details });
  } catch (err) {
    console.error('[jobs GET /:id/gl-details] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/jobs/:id — delete a job and its items
router.delete('/:id', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    deleteJob(req.params.id);
    res.json({ success: true, message: 'Job deleted' });
  } catch (err) {
    console.error('[jobs DELETE /:id] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/jobs/:id/cancel — cancel a running job
router.post('/:id/cancel', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (job.status !== 'running' && job.status !== 'queued' && job.status !== 'paused') {
      return res.status(400).json({ error: 'Can only cancel running, queued, or paused jobs' });
    }

    cancelJob(req.params.id);
    res.json({ success: true, message: 'Job cancelled' });
  } catch (err) {
    console.error('[jobs POST /:id/cancel] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/jobs/:id/pause — pause a running job
router.post('/:id/pause', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (job.status !== 'running') {
      return res.status(400).json({ error: 'Can only pause running jobs' });
    }

    pauseJob(req.params.id);
    res.json({ success: true, message: 'Job paused' });
  } catch (err) {
    console.error('[jobs POST /:id/pause] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/jobs/:id/resume — resume a paused job
router.post('/:id/resume', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (job.status !== 'paused') {
      return res.status(400).json({ error: 'Can only resume paused jobs' });
    }

    resumeJob(req.params.id);
    res.json({ success: true, message: 'Job resumed' });
  } catch (err) {
    console.error('[jobs POST /:id/resume] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/jobs/:id/progress — get job progress for loading bar
router.get('/:id/progress', (req, res) => {
  try {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const percentage = job.total > 0 ? Math.round((job.completed / job.total) * 100) : 0;

    res.json({
      jobId: req.params.id,
      status: job.status,
      percentage: Math.min(percentage, 100), // Cap at 100%
      completed: job.completed || 0,
      total: job.total || 0,
      failed: job.failed || 0,
      label: job.label,
      updated_at: job.updated_at
    });
  } catch (err) {
    console.error('[jobs GET /:id/progress] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
