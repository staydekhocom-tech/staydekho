const router = require('express').Router();
const { protect, teamOrAdmin, adminOnly } = require('../middleware/auth');
const { CrmSegment } = require('../db/models');
const crm = require('../services/crm');

router.use(protect);

// Inbox side panel badge — anyone who can open a WhatsApp chat may see it.
router.get('/lookup', (req, res, next) => {
  const u = req.user;
  if (u?.role === 'admin' || (u?.role === 'team' && ['contacts', 'whatsapp', 'wa_guests'].some(p => u.permissions?.includes(p)))) return next();
  return res.status(403).json({ error: 'Access required: contacts' });
}, async (req, res) => {
  try {
    const s = await crm.lookup(req.query.phone, req.user.role);
    const canOpen = req.user.role === 'admin' || req.user.permissions?.includes('contacts');
    res.json({ contact: s, can_open: !!canOpen });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/contacts', teamOrAdmin('contacts'), async (req, res) => {
  try { res.json(await crm.list({ ...req.query, role: req.user.role })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Full guest list leaves the system here, so admin only.
router.get('/export', adminOnly, async (req, res) => {
  try {
    const csv = await crm.exportCsv(req.query, req.user.role);
    const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="staydekho-contacts-${day}.csv"`);
    res.send(csv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/segments', teamOrAdmin('contacts'), async (req, res) => {
  try {
    const segs = await CrmSegment.find({}).sort({ created_at: -1 }).lean();
    const out = [];
    for (const g of segs) {
      const filters = crm.normFilters(g.filters, req.user.role);
      out.push({ id: String(g._id), name: g.name, filters, created_by: g.created_by, count: (await crm.filtered(filters, req.user.role)).length });
    }
    res.json({ segments: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/segments', teamOrAdmin('contacts'), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'Name required' });
    const filters = crm.normFilters(req.body?.filters || {}, req.user.role);
    if (!Object.keys(filters).length) return res.status(400).json({ error: 'Pick at least one filter first' });
    if (await CrmSegment.countDocuments() >= 100) return res.status(400).json({ error: 'Too many saved groups — delete some first' });
    const g = await CrmSegment.create({ name, filters, created_by: req.user.name || req.user.email || '' });
    res.json({ segment: { id: String(g._id), name: g.name, filters, created_by: g.created_by, count: (await crm.filtered(filters, req.user.role)).length } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/segments/:id', teamOrAdmin('contacts'), async (req, res) => {
  try {
    const g = await CrmSegment.findById(req.params.id).lean().catch(() => null);
    if (!g) return res.status(404).json({ error: 'Not found' });
    const me = req.user.name || req.user.email || '';
    if (req.user.role !== 'admin' && g.created_by !== me) return res.status(403).json({ error: 'Only admin or whoever saved it can delete this' });
    await CrmSegment.deleteOne({ _id: g._id });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/contacts/:key', teamOrAdmin('contacts'), async (req, res) => {
  try {
    const c = await crm.get(String(req.params.key), req.user.role);
    if (!c) return res.status(404).json({ error: 'Contact not found' });
    res.json({ contact: c });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/contacts/:key', teamOrAdmin('contacts'), async (req, res) => {
  try {
    await crm.save(String(req.params.key), req.body || {}, req.user.name || req.user.email || '');
    res.json({ contact: await crm.get(String(req.params.key), req.user.role) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

module.exports = router;
