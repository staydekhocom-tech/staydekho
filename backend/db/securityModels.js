// ── Security-only collections ─────────────────────────────
// Kept out of models.js on purpose: these are internal bookkeeping for the
// security layer, never shown in the admin panel.
const mongoose = require('mongoose');
const { Schema } = mongoose;

// Failed login / OTP / PIN attempts, keyed by e.g. "staff-pin:9876543210".
// Mongo-backed (not in-memory) so the lockout holds across Railway restarts
// and multiple instances. Rows delete themselves once expires_at passes.
const authAttemptSchema = new Schema({
  key:          { type: String, required: true, unique: true },
  count:        { type: Number, default: 0 },
  locked_until: { type: Date, default: null },
  expires_at:   { type: Date, required: true },
});
authAttemptSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

// What a Razorpay order was created FOR. confirm-booking reads the booking
// details from here — never from the browser — and claims the row exactly
// once, so one payment can only ever become one booking.
const pendingOrderSchema = new Schema({
  order_id:       { type: String, required: true, unique: true },
  // A logged-in website guest, or (without login) the quote link it was paid on.
  user_id:        { type: Schema.Types.ObjectId, ref: 'User', default: null, required() { return !this.quote_link_id; } },
  quote_link_id:  { type: Schema.Types.ObjectId, default: null, index: true },
  guest_name:     { type: String, default: '' },
  guest_phone:    { type: String, default: '' },
  notes:          { type: String, default: '' },
  property_id:    { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  checkin:        { type: String, required: true },   // YYYY-MM-DD
  checkout:       { type: String, required: true },
  guests:         { type: Number, default: 1 },
  nights:         { type: Number, required: true },
  total_amount:   { type: Number, required: true },
  amount:         { type: Number, required: true },   // advance, rupees
  balance_amount: { type: Number, required: true },
  amount_paise:   { type: Number, required: true },
  addons:         { type: [{ _id: false, id: String, name: String, unit: String, price: Number, qty: Number, total: Number }], default: undefined },
  addons_total:   { type: Number, default: 0 },
  addons_key:     { type: String, default: '' },
  status:         { type: String, default: 'created', enum: ['created', 'used', 'refunded'] },
  payment_id:     { type: String, default: null },
  created_at:     { type: Date, default: Date.now },
});
// Unused orders are worthless after a few days — let Mongo clean them up.
pendingOrderSchema.index({ created_at: 1 }, { expireAfterSeconds: 7 * 24 * 3600, partialFilterExpression: { status: 'created' } });

module.exports = {
  AuthAttempt:  mongoose.models.AuthAttempt  || mongoose.model('AuthAttempt',  authAttemptSchema),
  PendingOrder: mongoose.models.PendingOrder || mongoose.model('PendingOrder', pendingOrderSchema),
};
