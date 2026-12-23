// One link per quote: www.staydekho.com/q/<token> shows the guest every quoted
// villa with all photos, details and the exact price they were given.
const crypto = require('crypto');
const { Property, WAQuoteLink } = require('../db/models');
const stay = require('./stayQuote');
const cat = require('./waCatalog');
const qpay = require('./quotePay');
const addons = require('./addons');

const SITE = 'https://www.staydekho.com';
const DAYS = 7;
const REOPEN_MS = 10 * 60e3;   // reloads within this time count as the same visit
const LEADS_NUMBER = '918769222983', MAIN_NUMBER = '918769905983';

// The guest should answer in the chat the quote came from. Interakt gives the
// number itself; Meta only an internal id.
function replyNumber(lead) {
  const n = String(lead.business_phone_id || '').replace(/\D/g, '');
  if (/^91[6-9]\d{9}$/.test(n)) return n;
  return lead.line === 'guests' ? MAIN_NUMBER : LEADS_NUMBER;
}

const urlOf = l => `${SITE}/q/${l.token}`;

const create = ({ lead, trip, rows, by }) => WAQuoteLink.create({
  token: crypto.randomBytes(16).toString('base64url'),
  lead_id: lead._id, reply_to: replyNumber(lead), by,
  checkin: trip.checkin, checkout: trip.checkout, nights: trip.nights, guests: trip.guests,
  items: rows.map(r => ({ property_id: r.p._id, name: r.name, total: r.total, discount: r.discount })),
  expires_at: new Date(Date.now() + DAYS * 864e5),
});

const find = token => (/^[\w-]{22}$/.test(String(token || '')) ? WAQuoteLink.findOne({ token }) : null);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const expired = l => l.expires_at < new Date() || l.checkin < today();

// Public. Anyone holding the link sees this, so nothing about the guest, the
// owner or our team goes in.
async function page(token) {
  let l = await find(token); if (!l) return null;
  if (!l.booking_id) { 
    // Razorpay being slow must not keep the page from opening.
    await Promise.race([qpay.settle(l), new Promise(r => setTimeout(r, 5000))]); l = await find(token);
  }
  const b = await qpay.activeBooking(l);
  if (b && b.checkout >= today()) {
    const p = await Property.findById(b.property_id).lean();
    return {
      checkin: b.checkin, checkout: b.checkout, nights: b.nights, guests: b.guests, reply_to: l.reply_to,
      booked: { no: b.booking_no, paid: b.balance_paid ? b.total_amount : b.amount, balance: b.balance_paid ? 0 : b.balance_amount, total: b.total_amount, addons: (b.addons || []).map(a => ({ name: addons.label(a), total: a.total })) },
      villas: p ? [{ name: l.items.find(i => String(i.property_id) === String(b.property_id))?.name || p.name, available: true, ...cat.details(p) }] : [],
    };
  }
  if (expired(l)) return { expired: true, reply_to: l.reply_to };
  const ids = l.items.map(i => i.property_id);
  const [props, busy, extras] = await Promise.all([
    Property.find({ _id: { $in: ids }, status: 'Active' }).lean(),
    stay.busyMap(ids, l.checkin, l.checkout),
    addons.list(),
  ]);
  const by = new Map(props.map(p => [String(p._id), p]));
  return {
    checkin: l.checkin, checkout: l.checkout, nights: l.nights, guests: l.guests,
    valid_until: l.expires_at, reply_to: l.reply_to, refunded: !!l.refunded_at,
    villas: l.items.map(i => {
      const p = by.get(String(i.property_id));
      const base = { id: String(i.property_id), name: i.name, total: i.total, discount: i.discount || 0, advance: Math.round(i.total * 0.30), per_person: Math.round(i.total / l.guests) };
      if (!p) return { ...base, available: false, images: [], amenities: [], rules: [], nearby: [] };
      return { ...base, available: !busy.has(String(p._id)), addons: addons.forVilla(extras, p._id, l.guests), ...cat.details(p) };
    }),
  };
}

async function opened(token) {
  const l = await find(token); if (!l || expired(l)) return;
  const now = new Date();
  // Conditional update: a double load must not count twice.
  const hit = await WAQuoteLink.updateOne(
    { _id: l._id, $or: [{ last_opened_at: null }, { last_opened_at: { $lt: new Date(now - REOPEN_MS) } }] },
    { $set: { last_opened_at: now, ...(l.opened_at ? {} : { opened_at: now }) }, $inc: { opens: 1 } });
  if (hit.modifiedCount) require('./quoteFollow').onOpened(l._id).catch(e => console.error('Quote open alert:', e.message));
  return !!hit.modifiedCount;
}

// For paying: only a live link.
async function live(token) {
  const l = await find(token);
  if (!l) throw Object.assign(new Error('Quote not found'), { status: 404 });
  return l;
}

module.exports = { create, page, opened, urlOf, replyNumber, live, expired };
