const router   = require('express').Router();
const crypto   = require('crypto');
const Razorpay = require('razorpay');
const mongoose = require('mongoose');
const { Booking, Payment, Property, DatePrice, User } = require('../db/models');
const { PendingOrder } = require('../db/securityModels');
const { protect } = require('../middleware/auth');
const { safeEqual, isIsoDate } = require('../utils/security');
const { blockCalendarForBooking, createCleaningTaskForCheckout, notifyGuestBookingCreated } = require('../services/bookingAutomation');

// Lazy init — reads env vars at call time, not at module load
function getRazorpay() {
  const key_id     = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) throw new Error('Razorpay keys not configured in environment variables');
  return new Razorpay({ key_id, key_secret });
}

// Extract best error message from Razorpay SDK errors
function rzpErrMsg(err) {
  return err?.error?.description
    || err?.error?.reason
    || err?.description
    || err?.message
    || JSON.stringify(err)
    || 'Payment order creation failed';
}

// ── Helpers ───────────────────────────────────────────────
const MAX_NIGHTS = 30;

function validRzpSignature(orderId, paymentId, signature) {
  if (typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqual(expected, signature);
}

// Server-side price for a stay — the ONLY place booking money is calculated.
async function quoteStay(property, checkin, checkout) {
  const cin  = new Date(checkin  + 'T12:00:00');
  const cout = new Date(checkout + 'T12:00:00');
  const nights = Math.round((cout - cin) / 86400000);
  const dpRows = await DatePrice.find({
    property_id: property._id, date: { $gte: checkin, $lt: checkout },
    blocked: false, price: { $ne: null },
  }).lean();
  const dpMap = new Map(dpRows.map(dp => [dp.date, dp.price]));
  let base = 0;
  for (let i = 0; i < nights; i++) {
    const d = new Date(cin); d.setDate(d.getDate() + i);
    const price = Number(dpMap.get(d.toISOString().split('T')[0]) ?? property.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error('Invalid nightly price configured');
    base += price;
  }
  const gstRate = (base / nights) > 7500 ? 0.18 : 0.05;
  const total   = base + Math.round(base * gstRate);
  const advance = Math.round(total * 0.30);
  return { nights, total, advance, balance: total - advance };
}

async function datesTaken(propertyId, checkin, checkout, excludeId) {
  const q = {
    property_id: propertyId,
    status:   { $nin: ['cancelled', 'checked_out'] },
    checkin:  { $lt: checkout },
    checkout: { $gt: checkin },
  };
  if (excludeId) q._id = { $ne: excludeId };
  if (await Booking.exists(q)) return true;
  return !!(await DatePrice.exists({ property_id: propertyId, blocked: true, date: { $gte: checkin, $lt: checkout } }));
}

const cleanText  = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max) : '');
const cleanPhone = v => (typeof v === 'string' || typeof v === 'number') ? String(v).replace(/\D/g, '').slice(-10) : '';

// Turns a paid PendingOrder into a confirmed booking — exactly once. Used by
// confirm-booking (browser) AND the Razorpay webhook (if the browser closed
// before confirming), whichever arrives first. Returns { booking } or
// { error, status }.
async function finalizePendingOrder(po, payment, guest = {}) {
  // Claim the order atomically: a second call (double click, webhook racing
  // the browser, replayed request) gets nothing and is told the booking exists.
  const claimed = await PendingOrder.findOneAndUpdate(
    { _id: po._id, status: 'created' },
    { status: 'used', payment_id: payment.id },
    { new: true }
  ).lean();
  if (!claimed) {
    const existing = await Booking.findOne({ razorpay_payment_id: payment.id }).lean();
    if (existing) return { booking: existing, already: true };
    return { status: 409, error: 'This payment has already been used.' };
  }

  const rzp = getRazorpay();
  // Make sure the money is actually captured (accounts without auto-capture).
  if (payment.status === 'authorized') {
    try { payment = await rzp.payments.capture(payment.id, po.amount_paise, 'INR'); }
    catch (e) {
      await PendingOrder.findByIdAndUpdate(po._id, { status: 'created', payment_id: null });
      console.error('Capture failed', payment.id, e?.error?.description || e.message);
      return { status: 402, error: 'Payment could not be completed. No money was taken — please try again.' };
    }
  }

  // Dates may have been taken while the guest was paying → full refund.
  if (await datesTaken(po.property_id, po.checkin, po.checkout)) {
    try {
      await rzp.payments.refund(payment.id, { amount: po.amount_paise, speed: 'normal', notes: { reason: 'Dates no longer available', order_id: po.order_id } });
      await PendingOrder.findByIdAndUpdate(po._id, { status: 'refunded' });
    } catch (e) {
      console.error('🚨 AUTO-REFUND FAILED — refund manually:', payment.id, e?.error?.description || e.message);
    }
    return { status: 409, error: 'Sorry, these dates were just booked by someone else. Your full payment is being refunded.' };
  }

  const user = await User.findById(po.user_id).lean();
  const bookingNo = (await Booking.countDocuments()) + 1;
  const booking = await Booking.create({
    user_id:        po.user_id,
    booking_no:     bookingNo,
    property_id:    po.property_id,
    guest_name:     cleanText(guest.name, 80)   || user?.name  || 'Guest',
    guest_email:    cleanText(guest.email, 200) || user?.email || '',
    guest_phone:    cleanPhone(guest.phone)     || user?.phone || '',
    checkin:        po.checkin,
    checkout:       po.checkout,
    guests:         po.guests,
    nights:         po.nights,
    amount:         po.amount,
    total_amount:   po.total_amount,
    balance_amount: po.balance_amount,
    payment_type:   'partial',
    balance_paid:   false,
    status:         'confirmed',
    razorpay_order_id:   po.order_id,
    razorpay_payment_id: payment.id,
  });
  await Payment.create({
    booking_id: booking._id, razorpay_order_id: po.order_id, razorpay_payment_id: payment.id,
    amount: po.amount_paise, currency: 'INR', status: 'captured',
  });

  const confirmed = await Booking.findById(booking._id)
    .populate('property_id', 'name owner_name owner_phone caretaker_name caretaker_phone').lean();
  if (confirmed) {
    const emailData = { ...confirmed, property_name: confirmed.property_id?.name, id: confirmed._id.toString() };
    notifyGuestBookingCreated(emailData, emailData.property_name).catch(e => console.error('Notify:', e.message));
    blockCalendarForBooking(confirmed.property_id._id, confirmed.checkin, confirmed.checkout).catch(() => {});
    createCleaningTaskForCheckout(confirmed.property_id._id, confirmed.checkout).catch(() => {});
    require('../services/whatsapp').notifyTeamNewBooking(confirmed, confirmed.property_id).catch(() => {});
  }
  return { booking };
}

// POST /api/payments/create-guest-order
// Prices the stay ON THE SERVER, creates the Razorpay order, and remembers
// exactly what this order is for (PendingOrder). The booking itself is only
// created after the payment is verified with Razorpay.
router.post('/create-guest-order', protect, async (req, res) => {
  try {
    const { property_id, checkin, checkout } = req.body;
    if (!mongoose.isValidObjectId(property_id) || !isIsoDate(checkin) || !isIsoDate(checkout))
      return res.status(400).json({ error: 'property_id, checkin and checkout (YYYY-MM-DD) are required' });

    const today = new Date().toISOString().slice(0, 10);
    if (checkin < today) return res.status(400).json({ error: 'Check-in date is in the past' });
    if (checkout <= checkin) return res.status(400).json({ error: 'Check-out must be after check-in' });

    const property = await Property.findOne({ _id: property_id, status: 'Active' }).lean();
    if (!property) return res.status(404).json({ error: 'Property not found or inactive' });

    const maxGuests = Number(property.max_guests || property.guests) || 50;
    const guests = parseInt(req.body.guests, 10) || 1;
    if (guests < 1 || guests > maxGuests)
      return res.status(400).json({ error: `This property allows up to ${maxGuests} guests` });

    if (await datesTaken(property._id, checkin, checkout))
      return res.status(409).json({ error: 'These dates are not available. Please choose different dates.' });

    const q = await quoteStay(property, checkin, checkout);
    if (q.nights < 1 || q.nights > MAX_NIGHTS)
      return res.status(400).json({ error: `Online booking is for 1–${MAX_NIGHTS} nights. Contact us for longer stays.` });

    const amountInPaise = Math.round(q.advance * 100);
    if (amountInPaise < 100) return res.status(400).json({ error: 'Amount too low' });

    const order = await getRazorpay().orders.create({
      amount:   amountInPaise,
      currency: 'INR',
      receipt:  `go_${Date.now()}`.slice(0, 40),
      notes:    { property_id: String(property._id), user_id: String(req.user.id), checkin, checkout },
    });

    await PendingOrder.create({
      order_id: order.id, user_id: req.user.id, property_id: property._id,
      checkin, checkout, guests, nights: q.nights,
      total_amount: q.total, amount: q.advance, balance_amount: q.balance, amount_paise: amountInPaise,
    });

    res.json({
      order_id:      order.id,
      amount:        order.amount,
      currency:      order.currency,
      key_id:        process.env.RAZORPAY_KEY_ID,
      property_name: property.name,
      // Display only — the server never reads this back.
      booking_meta:  { property_id, checkin, checkout, guests, nights: q.nights, total_amount: q.total, amount: q.advance, balance_amount: q.balance },
    });
  } catch (err) {
    console.error('create-guest-order error:', err);
    res.status(500).json({ error: 'Could not start payment. Please try again.' });
  }
});

// POST /api/payments/confirm-booking
// Trusts nothing from the browser except the Razorpay ids + signature:
// the booking details come from our PendingOrder, and the payment's order,
// amount and status are re-checked directly with Razorpay.
router.post('/confirm-booking', protect, async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, guest_name, guest_email, guest_phone } = req.body;
  if (!validRzpSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature))
    return res.status(400).json({ error: 'Payment verification failed — invalid signature' });

  try {
    const po = await PendingOrder.findOne({ order_id: razorpay_order_id, user_id: req.user.id }).lean();
    if (!po) return res.status(400).json({ error: 'Payment order not recognised' });

    const payment = await getRazorpay().payments.fetch(razorpay_payment_id);
    if (payment.order_id !== po.order_id || Number(payment.amount) !== po.amount_paise ||
        payment.currency !== 'INR' || !['captured', 'authorized'].includes(payment.status)) {
      console.warn('🚨 confirm-booking payment mismatch', { order: po.order_id, payment: razorpay_payment_id, status: payment.status, amount: payment.amount });
      return res.status(400).json({ error: 'Payment could not be verified' });
    }

    const r = await finalizePendingOrder(po, payment, { name: guest_name, email: guest_email, phone: guest_phone });
    if (r.error) return res.status(r.status).json({ error: r.error });
    if (String(r.booking.user_id) !== String(req.user.id)) return res.status(409).json({ error: 'This payment has already been used.' });
    res.json({ success: true, booking_id: r.booking._id.toString(), booking_no: r.booking.booking_no });
  } catch (err) {
    console.error('confirm-booking error:', err);
    res.status(500).json({ error: 'Booking confirmation failed — please contact support with your payment ID.' });
  }
});

// POST /api/payments/create-order
// body: { booking_id }  — creates a Razorpay order for the given booking
router.post('/create-order', protect, async (req, res) => {
  try {
    const { booking_id } = req.body;
    if (!mongoose.isValidObjectId(booking_id)) return res.status(400).json({ error: 'booking_id is required' });

    const booking = await Booking.findById(booking_id).lean();
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (req.user.role !== 'admin' && booking.user_id?.toString() !== req.user.id)
      return res.status(403).json({ error: 'Not authorized' });
    if (booking.status !== 'pending')
      return res.status(400).json({ error: 'Booking is not in pending state' });

    const amountInPaise = Math.round(Number(booking.amount) * 100);
    if (!Number.isFinite(amountInPaise) || amountInPaise < 100) return res.status(400).json({ error: 'Booking amount too low (minimum ₹1)' });

    const order = await getRazorpay().orders.create({
      amount:   amountInPaise,
      currency: 'INR',
      receipt:  `bk_${booking._id}_${Date.now()}`.slice(0, 40),
      notes:    { booking_id: booking._id.toString(), user_id: String(req.user.id) },
    });

    await Payment.create({
      booking_id: booking._id, razorpay_order_id: order.id, amount: amountInPaise, currency: 'INR', status: 'created',
    });
    await Booking.findByIdAndUpdate(booking._id, { razorpay_order_id: order.id });

    res.json({ order_id: order.id, amount: order.amount, currency: order.currency, key_id: process.env.RAZORPAY_KEY_ID, booking_id: booking._id.toString() });
  } catch (err) {
    console.error('create-order error:', err);
    res.status(500).json({ error: 'Could not start payment. Please try again.' });
  }
});

// POST /api/payments/verify  — for bookings created via POST /api/bookings
// The order must be THIS booking's latest order, and Razorpay must confirm
// the payment belongs to it for the full amount.
router.post('/verify', protect, async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, booking_id } = req.body;
  if (!mongoose.isValidObjectId(booking_id) || !validRzpSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature))
    return res.status(400).json({ error: 'Payment signature verification failed' });

  try {
    const booking = await Booking.findById(booking_id).lean();
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (req.user.role !== 'admin' && booking.user_id?.toString() !== req.user.id)
      return res.status(403).json({ error: 'Not authorized' });
    if (booking.status !== 'pending') {
      if (booking.razorpay_payment_id === razorpay_payment_id) return res.json({ success: true, booking_id: String(booking._id), message: 'Already confirmed' });
      return res.status(400).json({ error: 'Booking is not awaiting payment' });
    }
    if (booking.razorpay_order_id !== razorpay_order_id)
      return res.status(400).json({ error: 'Payment does not belong to this booking' });
    if (await Booking.exists({ razorpay_payment_id }))
      return res.status(409).json({ error: 'This payment has already been used' });

    const payRow = await Payment.findOne({ razorpay_order_id, booking_id: booking._id }).lean();
    const payment = await getRazorpay().payments.fetch(razorpay_payment_id);
    if (!payRow || payment.order_id !== razorpay_order_id || Number(payment.amount) !== payRow.amount ||
        !['captured', 'authorized'].includes(payment.status)) {
      console.warn('🚨 verify payment mismatch', { booking: booking_id, payment: razorpay_payment_id });
      return res.status(400).json({ error: 'Payment could not be verified' });
    }
    if (payment.status === 'authorized') await getRazorpay().payments.capture(payment.id, payRow.amount, 'INR');

    // Atomic: only flips a still-pending booking.
    const flipped = await Booking.findOneAndUpdate(
      { _id: booking_id, status: 'pending' },
      { status: 'confirmed', razorpay_payment_id }
    );
    if (!flipped) return res.status(409).json({ error: 'Booking was already updated' });
    await Payment.findByIdAndUpdate(payRow._id, { razorpay_payment_id, razorpay_signature, status: 'captured' });

    const confirmed = await Booking.findById(booking_id)
      .populate('property_id', 'name owner_name owner_phone caretaker_name caretaker_phone').lean();
    if (confirmed) {
      const emailData = { ...confirmed, property_name: confirmed.property_id?.name, id: confirmed._id.toString() };
      notifyGuestBookingCreated(emailData, emailData.property_name).catch(e => console.error('Notify error:', e.message));
      blockCalendarForBooking(confirmed.property_id._id, confirmed.checkin, confirmed.checkout).catch(e => console.error('Calendar block error:', e.message));
      createCleaningTaskForCheckout(confirmed.property_id._id, confirmed.checkout).catch(e => console.error('Cleaning task error:', e.message));
      require('../services/whatsapp').notifyTeamNewBooking(confirmed, confirmed.property_id).catch(e => console.error('Team WhatsApp error:', e.message));
    }

    res.json({ success: true, booking_id: String(booking_id), message: 'Payment verified and booking confirmed' });
  } catch (err) {
    console.error('verify error:', err);
    res.status(500).json({ error: 'Payment verification failed — please contact support with your payment ID.' });
  }
});

// POST /api/payments/webhook  — Razorpay webhook (raw body, already set in server.js)
router.post('/webhook', async (req, res) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) return res.json({ status: 'ignored' });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Invalid body' });

  const expected = crypto.createHmac('sha256', webhookSecret).update(req.body).digest('hex');
  if (!safeEqual(expected, req.headers['x-razorpay-signature']))
    return res.status(400).json({ error: 'Invalid webhook signature' });

  let event;
  try { event = JSON.parse(req.body.toString()); }
  catch { return res.status(400).json({ error: 'Invalid JSON' }); }

  if (String(event.event || '').startsWith('payment_link.')) {
    await require('../services/waPayLink').onWebhook(event).catch(e => console.error('Pay-link webhook:', e.message));
  }

  if (event.event === 'payment.captured') {
    const payment = event.payload?.payment?.entity;
    if (payment?.order_id) {
      try {
        // Website checkout whose browser closed before confirm-booking ran:
        // money is captured, so create the booking from our own record.
        const po = await PendingOrder.findOne({ order_id: payment.order_id, status: 'created' }).lean();
        if (po && Number(payment.amount) === po.amount_paise) {
          const r = await finalizePendingOrder(po, payment);
          if (r.error) console.error('Webhook finalize:', r.error, payment.id);
        }

        const pay = await Payment.findOne({ razorpay_order_id: payment.order_id }).lean();
        if (pay && pay.status !== 'captured' && Number(payment.amount) === pay.amount) {
          await Payment.findByIdAndUpdate(pay._id, { status: 'captured', razorpay_payment_id: payment.id });
          await Booking.findOneAndUpdate(
            { _id: pay.booking_id, status: 'pending', razorpay_order_id: payment.order_id },
            { status: 'confirmed', razorpay_payment_id: payment.id }
          );
        }
      } catch (e) {
        console.error('Webhook processing error:', e.message);
      }
    }
  }

  res.json({ status: 'ok' });
});

// GET /api/payments  — admin: all payments
router.get('/', protect, async (req, res) => {
  if (req.user.role !== 'admin')
    return res.status(403).json({ error: 'Admin only' });
  try {
    const payments = await Payment.find()
      .populate({
        path:     'booking_id',
        select:   'guest_name guest_email property_id',
        populate: { path: 'property_id', select: 'name' },
      })
      .sort({ created_at: -1 })
      .limit(100)
      .lean();

    const rows = payments.map(p => ({
      ...p,
      guest_name:    p.booking_id?.guest_name,
      guest_email:   p.booking_id?.guest_email,
      property_name: p.booking_id?.property_id?.name,
    }));

    res.json({ payments: rows });
  } catch (err) {
    console.error('payments list error:', err);
    res.status(500).json({ error: 'Could not load payments' });
  }
});

module.exports = router;
