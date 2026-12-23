const router = require('express').Router();
const { protect, adminOnly } = require('../middleware/auth');
const report = require('../services/morningReport');

router.use(protect, adminOnly);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!e.status) console.error('Morning report failed:', e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not load the report' });
  }
};
router.get('/', run(async () => ({ report: await report.build(), config: await report.getConfig() })));
router.put('/', run(async req => ({ config: await report.saveConfig(req.body || {}) })));
router.post('/test', run(async () => ({ sent: await report.pushNow() })));

module.exports = router;
