const router = require('express').Router();
const mongoose = require('mongoose');
const { protect, adminOnly } = require('../middleware/auth');
const { WhatsAppLead } = require('../db/models');
const ai = require('../services/waAI');
const { canWa, canSee } = require('./interakt').helpers;

const fail = (res, e) => res.status(e.status || 500).json({ error: e.status ? e.message : 'AI error — try again' });
const isAdmin = req => req.user?.role === 'admin';

// Inbox only needs to know whether to show the AI buttons.
router.get('/status', protect, canWa, async (req, res) => {
  const c = await ai.getConfig();
  res.json({ enabled: c.enabled, can_use: c.enabled && (isAdmin(req) || c.team_access), auto: c.enabled && c.auto.enabled ? c.auto.mode : 'off' });
});

async function leadFor(req, res) {
  const c = await ai.getConfig();
  if (!isAdmin(req) && !c.team_access) { res.status(403).json({ error: 'AI is for admins only right now' }); return null; }
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) { res.status(404).json({ error: 'Chat not found' }); return null; }
  const lead = await WhatsAppLead.findById(req.params.id);
  if (!lead || !canSee(req, lead)) { res.status(404).json({ error: 'Chat not found' }); return null; }
  return lead;
}
const by = req => req.user?.name || req.user?.email || '';

router.post('/leads/:id/suggest', protect, canWa, async (req, res) => {
  const lead = await leadFor(req, res); if (!lead) return;
  try { res.json(await ai.suggest(lead, { tweak: req.body?.tweak, draft: req.body?.draft, by: by(req) })); } catch (e) { fail(res, e); }
});
router.post('/leads/:id/extract', protect, canWa, async (req, res) => {
  const lead = await leadFor(req, res); if (!lead) return;
  try { res.json(await ai.extract(lead, { by: by(req) })); } catch (e) { fail(res, e); }
});
router.post('/leads/:id/summary', protect, canWa, async (req, res) => {
  const lead = await leadFor(req, res); if (!lead) return;
  try { res.json(await ai.summary(lead, { by: by(req) })); } catch (e) { fail(res, e); }
});
// Clears the test-mode draft / handoff flag once someone has looked at it.
router.post('/leads/:id/dismiss', protect, canWa, async (req, res) => {
  const lead = await leadFor(req, res); if (!lead) return;
  lead.ai.draft = ''; lead.ai.draft_at = null;
  if (req.body?.handoff) lead.ai.handoff_at = null;
  await lead.save();
  res.json({ ok: true });
});

router.get('/settings', protect, adminOnly, async (req, res) => {
  try { res.json(await ai.overview()); } catch (e) { fail(res, e); }
});
router.put('/settings', protect, adminOnly, async (req, res) => {
  try { await ai.saveConfig(req.body || {}); res.json(await ai.overview()); } catch (e) { fail(res, e); }
});
router.get('/log', protect, adminOnly, async (req, res) => {
  try { res.json({ log: await ai.log(req.query.limit) }); } catch (e) { fail(res, e); }
});
router.post('/compare', protect, adminOnly, async (req, res) => {
  try { res.json({ items: await ai.compare(req.body?.n, by(req)) }); } catch (e) { fail(res, e); }
});
router.post('/teach', protect, adminOnly, async (req, res) => {
  try { res.json({ items: await ai.teach(req.body?.n, by(req)) }); } catch (e) { fail(res, e); }
});

module.exports = router;
