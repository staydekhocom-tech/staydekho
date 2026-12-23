// Price and availability of a stay: the website checkout, the inbox quotes and
// the AI all read it from here, so a guest never sees two different answers.
const { Booking, Property, DatePrice, IcalBlock, IcalSource } = require('../db/models');

const MAX_NIGHTS = 30;
const nightsBetween = (checkin, checkout) => Math.round((new Date(checkout + 'T12:00:00') - new Date(checkin + 'T12:00:00')) / 86400000);

// dpRows = this villa's unblocked DatePrice rows that carry a price.
function priceStay(property, checkin, checkout, dpRows) {
  const cin  = new Date(checkin  + 'T12:00:00');
  const nights = nightsBetween(checkin, checkout);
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

async function quoteStay(property, checkin, checkout) {
  const dpRows = await DatePrice.find({
    property_id: property._id, date: { $gte: checkin, $lt: checkout },
    blocked: false, price: { $ne: null },
  }).lean();
  return priceStay(property, checkin, checkout, dpRows);
}

// Villas that can't be sold for these nights → why: 'booked' | 'blocked' | 'ota'.
async function busyMap(ids, checkin, checkout) {
  const [bks, blocked, ical, sources] = await Promise.all([
    Booking.find({ property_id: { $in: ids }, status: { $nin: ['cancelled', 'checked_out'] }, checkin: { $lt: checkout }, checkout: { $gt: checkin } }).select('property_id').lean(),
    DatePrice.find({ property_id: { $in: ids }, blocked: true, date: { $gte: checkin, $lt: checkout } }).select('property_id').lean(),
    IcalBlock.find({ property_id: { $in: ids }, start_date: { $lt: checkout }, end_date: { $gt: checkin } }).select('property_id synced_at').lean(),
    IcalSource.find({ property_id: { $in: ids } }).select('property_id last_synced').lean(),
  ]);
  // The sync never deletes events that vanished from Airbnb & co. (cancelled
  // there). One that every calendar of the villa has since skipped is gone.
  const oldest = new Map();
  for (const s of sources) {
    const k = String(s.property_id), t = s.last_synced ? new Date(s.last_synced).getTime() : 0;
    oldest.set(k, Math.min(oldest.has(k) ? oldest.get(k) : Infinity, t));
  }
  const busy = new Map();
  for (const b of ical) {
    const k = String(b.property_id);
    if (new Date(b.synced_at).getTime() >= (oldest.get(k) || 0) - 10 * 60e3) busy.set(k, 'ota');
  }
  blocked.forEach(b => busy.set(String(b.property_id), 'blocked'));
  bks.forEach(b => busy.set(String(b.property_id), 'booked'));
  return busy;
}

module.exports = { MAX_NIGHTS, nightsBetween, priceStay, quoteStay, busyMap };
