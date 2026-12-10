const router = require('express').Router();
const mongoose = require('mongoose');
const { protect, adminOnly } = require('../middleware/auth');
const { WACampaign, WACampaignRecipient } = require('../db/models');
const bc = require('../services/waBroadcast');

router.use(protect, adminOnly);

const fail = (res, e) => res.status(e.status || 500).json({ error: e.message, ...(e.will_send != null ? { will_send: e.will_send } : {}) });
async function load(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) { res.status(404).json({ error: 'Broadcast not found' }); return null; }
  const c = await WACampaign.findById(req.params.id);
  if (!c) res.status(404).json({ error: 'Broadcast not found' });
  return c;
}
async function withReport(c) { return { ...c.toJSON(), report: await bc.report(c) }; }

router.get('/settings', async (_req, res) => {
  try { res.json(await bc.getSettings()); } catch (e) { fail(res, e); }
});
router.put('/settings', async (req, res) => {
  try { res.json(await bc.saveSettings({ rates: req.body?.rates })); } catch (e) { fail(res, e); }
});

router.get('/', async (_req, res) => {
  try {
    const list = await WACampaign.find({}).sort({ created_at: -1 }).limit(100);
    res.json({ campaigns: await Promise.all(list.map(withReport)) });
  } catch (e) { fail(res, e); }
});

// Counts + sample messages for the confirm screen, without saving anything.
router.post('/preview', async (req, res) => {
  try { res.json(await bc.previewPlan(await bc.resolveDraft(req.body || {}))); } catch (e) { fail(res, e); }
});

router.post('/', async (req, res) => {
  try {
    const d = await bc.resolveDraft(req.body || {});
    const c = await WACampaign.create({ ...d, created_by: req.user.name || req.user.email || '' });
    res.json({ campaign: await withReport(c) });
  } catch (e) { fail(res, e); }
});

router.put('/:id', async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (c.status !== 'draft') return res.status(400).json({ error: 'Only a draft can be edited' });
    const d = await bc.resolveDraft(req.body || {});
    const changed = d.template.id !== c.template.id || JSON.stringify(d.mapping) !== JSON.stringify(c.mapping);
    Object.assign(c, d);
    if (changed) c.tested_at = null; // a test only proves the message it actually sent
    await c.save();
    res.json({ campaign: await withReport(c) });
  } catch (e) { fail(res, e); }
});

router.get('/:id', async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    const filter = { campaign_id: c._id };
    if (['queued', 'sent', 'failed', 'cancelled'].includes(req.query.status)) filter.status = req.query.status;
    if (req.query.status === 'replied') filter.replied_at = { $ne: null };
    const recipients = await WACampaignRecipient.find(filter).sort({ _id: 1 }).limit(Math.min(Number(req.query.limit) || 200, 1000)).lean();
    res.json({ campaign: await withReport(c), recipients: recipients.map(r => ({ id: String(r._id), name: r.name, phone: r.phone, status: r.status, error: r.error, sent_at: r.sent_at, replied_at: r.replied_at })) });
  } catch (e) { fail(res, e); }
});

router.get('/:id/plan', async (req, res) => {
  try { const c = await load(req, res); if (!c) return; res.json(await bc.previewPlan(c)); } catch (e) { fail(res, e); }
});

router.post('/:id/test', async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (c.status !== 'draft') return res.status(400).json({ error: 'Tests are for drafts' });
    const r = await bc.sendTest(c, req.body?.phone, req.user.name);
    c.tested_at = new Date(); c.test_phone = r.phone;
    await c.save();
    res.json({ ok: true, ...r, campaign: await withReport(c) });
  } catch (e) { fail(res, e); }
});

router.post('/:id/start', async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    await bc.start(c, req.body || {});
    res.json({ campaign: await withReport(c) });
  } catch (e) { fail(res, e); }
});

for (const action of ['pause', 'resume', 'cancel']) {
  router.post(`/:id/${action}`, async (req, res) => {
    try {
      const c = await load(req, res); if (!c) return;
      await bc.setState(c, action);
      res.json({ campaign: await withReport(c) });
    } catch (e) { fail(res, e); }
  });
}

router.delete('/:id', async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (c.status !== 'draft') return res.status(400).json({ error: 'Only drafts can be deleted — cancel a running broadcast instead' });
    await WACampaign.deleteOne({ _id: c._id });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

module.exports = router;
