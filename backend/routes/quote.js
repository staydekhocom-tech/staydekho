// Public data for the guest quote page (quote.html, www.staydekho.com/q/<token>).
const router = require('express').Router();
const { serverError } = require('../utils/security');
const link = require('../services/quoteLink');
const qpay = require('../services/quotePay');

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

const payErr = (res, e) => {
  if (!e.status) console.error('Quote payment failed:', e?.error?.description || e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not start the payment. Please try again.', code: e.code });
};
router.post('/:token/pay', async (req, res) => {
  try {
    const l = await link.live(req.params.token);
    if (link.expired(l)) return res.status(410).json({ error: 'This quote has expired. Ask us for a new one.', code: 'expired' });
    res.json(await qpay.start(l, req.body || {}));
  } catch (e) { payErr(res, e); }
});
// Works on an expired link too: the guest may have paid at the last minute.
router.post('/:token/confirm', async (req, res) => {
  try { res.json(await qpay.confirm(await link.live(req.params.token), req.body || {})); } catch (e) { payErr(res, e); }
});

module.exports = router;
