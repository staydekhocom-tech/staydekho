const router = require('express').Router();
const { protect, adminOnly } = require('../middleware/auth');
const autos = require('../services/waAutomations');

router.use(protect, adminOnly);
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });

router.get('/', async (req, res) => {
  try { res.json(await autos.overview()); } catch (e) { fail(res, e); }
});
router.put('/', async (req, res) => {
  try { await autos.saveConfig(req.body || {}); res.json(await autos.overview()); } catch (e) { fail(res, e); }
});
router.get('/log', async (req, res) => {
  try {
    const a = typeof req.query.automation === 'string' && /^[a-z0-9_]{1,40}$/.test(req.query.automation) ? req.query.automation : '';
    res.json({ log: await autos.recentLog(a, req.query.limit) });
  } catch (e) { fail(res, e); }
});
router.post('/:id/test', async (req, res) => {
  try { res.json({ ok: true, ...(await autos.testJourney(req.params.id, req.body?.phone)) }); } catch (e) { fail(res, e); }
});
// Runs due journeys now instead of waiting for the 15-minute tick (quiet hours still apply).
router.post('/run', async (req, res) => {
  try { res.json({ result: await autos.run() }); } catch (e) { fail(res, e); }
});

module.exports = router;
