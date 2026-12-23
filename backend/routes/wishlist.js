const router = require('express').Router();
const { serverError } = require('../utils/security');
const { Wishlist } = require('../db/models');
const { protect } = require('../middleware/auth');
const { forViewer } = require('./properties');

// GET /api/wishlist — user ki wishlist (full property docs)
router.get('/', protect, async (req, res) => {
  try {
    const docs = await Wishlist.find({ user_id: req.user.id })
      .populate('property_id')
      .sort({ created_at: -1 })
      .lean();
    const properties = docs
      .filter(w => w.property_id)
      .map(w => forViewer(w.property_id, req.user));
    res.json({ properties });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/wishlist/ids — sirf IDs (quick check ke liye)
router.get('/ids', protect, async (req, res) => {
  try {
    const docs = await Wishlist.find({ user_id: req.user.id }, 'property_id').lean();
    res.json({ ids: docs.map(r => r.property_id.toString()) });
  } catch (err) {
    serverError(res, err);
  }
});

// POST /api/wishlist/:id — add
router.post('/:id', protect, async (req, res) => {
  try {
    await Wishlist.findOneAndUpdate(
      { user_id: req.user.id, property_id: req.params.id },
      { user_id: req.user.id, property_id: req.params.id },
      { upsert: true, new: true }
    );
    res.json({ wishlisted: true });
  } catch (err) {
    serverError(res, err);
  }
});

// DELETE /api/wishlist/:id — remove
router.delete('/:id', protect, async (req, res) => {
  try {
    await Wishlist.deleteOne({ user_id: req.user.id, property_id: req.params.id });
    res.json({ wishlisted: false });
  } catch (err) {
    serverError(res, err);
  }
});

module.exports = router;
