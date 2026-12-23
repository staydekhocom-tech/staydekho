const router = require('express').Router();
const { protect, adminOnly } = require('../middleware/auth');
const addons = require('../services/addons');
const { Property } = require('../db/models');

router.use(protect, adminOnly);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!e.status) console.error('Add-ons failed:', e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not load the add-ons' });
  }
};
router.get('/', run(async () => ({
  addons: await addons.list(),
  villas: (await Property.find({ status: 'Active' }).select('name').sort({ name: 1 }).lean()).map(p => ({ id: String(p._id), name: String(p.name || '').split('|')[0].trim() })),
})));
router.put('/', run(async req => ({ addons: await addons.save(req.body?.addons) })));

module.exports = router;
