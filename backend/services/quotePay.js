// Advance payment on the guest quote page. Same path as the website checkout
// (PendingOrder → finalizePendingOrder), so one payment is one booking and a
// villa taken meanwhile is refunded in full. No login: the quote link is the key.
const { Property, Booking, WhatsAppLead, WAQuoteLink, User } = require('../db/models');
const { PendingOrder } = require('../db/securityModels');
const stay = require('./stayQuote');
const addons = require('./addons');

// Lazy: routes/payments also calls back into this file.
const pay = () => require('../routes/payments');
const bad = (msg, status = 400, extra) => Object.assign(new Error(msg), { status, ...extra });
const REUSE_MS = 2 * 3600e3;
const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const cleanName = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) : '');

const activeBooking = async l => (l.booking_id ? Booking.findOne({ _id: l.booking_id, status: { $ne: 'cancelled' } }).lean() : null);

async function start(l, input) {
  await settle(l);
  l = await WAQuoteLink.findById(l._id);
  if (await activeBooking(l)) throw bad('This quote is already booked.', 409, { code: 'paid' });
  const item = l.items.find(i => String(i.property_id) === String(input.property_id || ''));
  if (!item) throw bad('Pick a villa from this quote');
  const name = cleanName(input.name);
  if (name.length < 2) throw bad('Enter the name for the booking');
  const p = await Property.findOne({ _id: item.property_id, status: 'Active' }).lean();
  if (!p || (await stay.busyMap([item.property_id], l.checkin, l.checkout)).size)
    throw bad('Sorry, this villa was just booked for your dates.', 409, { code: 'gone' });

  const extras = addons.price(await addons.list(), item.property_id, l, input.addons), extra = addons.sum(extras);
  const total = item.total + extra;
  // The guest must pay exactly what the page showed, even if we just changed a rate.
  if (input.total !== undefined && Number(input.total) !== total) throw bad('The price of an add-on has changed. Please check the new total.', 409, { code: 'changed' });
  const advance = Math.round(total * 0.30), paise = advance * 100;
  const lead = await WhatsAppLead.findById(l.lead_id).select('phone').lean();
  // A foreign number cut to 10 digits could be a stranger's, so it goes in the notes instead.
  const digits = String(lead?.phone || ''), indian = /^91[6-9]\d{9}$/.test(digits);
  const guest = { guest_name: name, guest_phone: indian ? digits.slice(2) : '', notes: `${extras.length ? `Add-ons: ${addons.text(extras)}. ` : ''}Paid on the WhatsApp quote page. Quote by ${l.by || 'team'}.${!indian && digits ? ` WhatsApp: +${digits}` : ''}` };

  const addons_key = extras.map(x => `${x.id}:${x.qty}:${x.total}`).join(',');
  // Pressing the button again must not pile up orders.
  let po = await PendingOrder.findOneAndUpdate(
    { quote_link_id: l._id, property_id: item.property_id, status: 'created', amount_paise: paise, total_amount: total, addons_key: addons_key || { $in: ['', null] }, created_at: { $gt: new Date(Date.now() - REUSE_MS) } }, guest, { new: true }).lean();
  if (!po) {
    const order = await pay().getRazorpay().orders.create({ amount: paise, currency: 'INR', receipt: `qt_${Date.now()}`, notes: { source: 'wa_quote', property_id: String(item.property_id), checkin: l.checkin, checkout: l.checkout } });
    po = (await PendingOrder.create({
      order_id: order.id, quote_link_id: l._id, property_id: item.property_id, ...guest,
      checkin: l.checkin, checkout: l.checkout, guests: l.guests, nights: l.nights,
      total_amount: total, amount: advance, balance_amount: total - advance, amount_paise: paise,
      addons: extras.length ? extras : undefined, addons_total: extra, addons_key,
    })).toObject();
  }
  return { order_id: po.order_id, amount: paise, currency: 'INR', key_id: process.env.RAZORPAY_KEY_ID, name: item.name };
}

async function confirm(l, b) {
  if (!pay().validRzpSignature(b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature)) throw bad('Payment could not be verified');
  const po = await PendingOrder.findOne({ order_id: b.razorpay_order_id, quote_link_id: l._id }).lean();
  if (!po) throw bad('Payment order not recognised');
  const payment = await pay().getRazorpay().payments.fetch(b.razorpay_payment_id);
  if (!matches(po, payment)) throw bad('Payment could not be verified');
  const r = await pay().finalizePendingOrder(po, payment);
  if (r.error) throw bad(r.error, r.status);
  return { success: true };
}
const matches = (po, p) => p.order_id === po.order_id && Number(p.amount) === po.amount_paise && p.currency === 'INR' && ['captured', 'authorized'].includes(p.status);

// Guest paid but the page never came back (common with UPI apps): ask Razorpay.
async function check(po) {
  const r = await pay().getRazorpay().orders.fetchPayments(po.order_id);
  const p = (r?.items || []).find(x => matches(po, x));
  if (p) await pay().finalizePendingOrder(po, p);
  return !!p;
}
async function settle(l) {
  const open = await PendingOrder.find({ quote_link_id: l._id, status: 'created' }).sort({ created_at: -1 }).limit(3).lean();
  for (const po of open) await check(po).catch(e => console.error('Quote payment check:', po.order_id, e?.error?.description || e.message));
}
let sweeping = false;
async function sweep(hours = 3) {
  if (sweeping) return; sweeping = true;
  try {
    const now = Date.now();
    const open = await PendingOrder.find({ quote_link_id: { $ne: null }, status: 'created', created_at: { $gt: new Date(now - hours * 3600e3), $lt: new Date(now - 90e3) } }).sort({ created_at: -1 }).limit(40).lean();
    for (const po of open) await check(po).catch(e => console.error('Quote payment sweep:', po.order_id, e?.error?.description || e.message));
  } finally { sweeping = false; }
}

async function push(lead, title, body, tag, teamTitle) {
  const url = lead ? `/admin.html#wa=${lead._id}` : '/admin.html', to = require('./waPush').sendTo;
  const admins = (await User.find({ role: 'admin' }).select('_id').lean()).map(u => String(u._id));
  to(admins, { title, body, tag, url }).catch(() => {});
  const owner = lead?.assigned_to_id && String(lead.assigned_to_id);
  if (teamTitle && owner && !admins.includes(owner)) to([owner], { title: teamTitle, body, tag, url }).catch(() => {});
}

// Called by finalizePendingOrder for orders that came from a quote.
async function onBooked(po, booking) {
  const l = await WAQuoteLink.findByIdAndUpdate(po.quote_link_id, { booking_id: booking._id, booked_property_id: po.property_id, paid_at: new Date() }, { new: true }).lean();
  const lead = l && await WhatsAppLead.findByIdAndUpdate(l.lead_id, { status: 'converted' }, { new: true });
  if (lead) require('./waInbox').events.emit('lead', { lead: lead.toJSON() });
  require('./crm').invalidate();
  const villa = l?.items.find(i => String(i.property_id) === String(po.property_id))?.name || 'Villa';
  await push(lead, `🎉 Advance paid ${inr(po.amount)} · ${po.guest_name}`, `${villa}, ${po.checkin} to ${po.checkout}. Booking confirmed.${po.addons?.length ? ` 🎁 ${addons.text(po.addons)}` : ''}`, `quote-paid-${po._id}`, `🎉 Your quote was booked · ${po.guest_name}`);
}
async function onRefunded(po, paymentId, ok) {
  const l = await WAQuoteLink.findByIdAndUpdate(po.quote_link_id, { refunded_at: new Date() }, { new: true }).lean();
  const lead = l && await WhatsAppLead.findById(l.lead_id).lean();
  await push(lead, ok ? `↩️ ${inr(po.amount)} refunded · ${po.guest_name}` : `🚨 Refund ${inr(po.amount)} by hand in Razorpay`,
    ok ? 'The villa was booked by someone else while the guest was paying. Offer another villa.' : `Automatic refund failed. Payment ${paymentId}, ${po.guest_name}.`, `quote-refund-${po._id}`);
}

module.exports = { start, confirm, settle, sweep, activeBooking, onBooked, onRefunded };
