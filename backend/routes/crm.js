const router = require('express').Router();
const { protect, teamOrAdmin } = require('../middleware/auth');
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
  try { res.json({ contacts: await crm.list({ q: req.query.q || '', role: req.user.role }) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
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
