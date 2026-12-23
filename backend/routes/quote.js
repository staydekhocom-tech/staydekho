// Public data for the guest quote page (quote.html, www.staydekho.com/q/<token>).
const router = require('express').Router();
const { serverError } = require('../utils/security');
const link = require('../services/quoteLink');

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/:token', async (req, res) => {
  try {
    const d = await link.page(req.params.token);
    if (!d) return res.status(404).json({ error: 'Quote not found' });
    res.json(d);
  } catch (e) { serverError(res, e); }
});

// Sent by the page's script, so WhatsApp's own link preview isn't counted.
router.post('/:token/open', async (req, res) => {
  await link.opened(req.params.token).catch(e => console.error('Quote open failed:', e.message));
  res.json({ ok: true });
});

module.exports = router;
