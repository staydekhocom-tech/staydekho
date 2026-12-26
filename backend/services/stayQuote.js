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

// Nights taken on Airbnb, Booking.com etc., from their synced calendars.
// The sync never deletes events that vanished there (cancelled bookings), so
// one that every calendar of the villa has since skipped is treated as gone.
async function otaBlocks(ids, from, to) {
  const [rows, sources] = await Promise.all([
    IcalBlock.find({ property_id: { $in: ids }, end_date: { $gt: from }, ...(to ? { start_date: { $lt: to } } : {}) })
      .select('property_id start_date end_date synced_at').sort({ start_date: 1 }).lean(),
    IcalSource.find({ property_id: { $in: ids } }).select('property_id last_synced').lean(),
  ]);
  const oldest = new Map();
  for (const s of sources) {
    const k = String(s.property_id), t = s.last_synced ? new Date(s.last_synced).getTime() : 0;
    oldest.set(k, Math.min(oldest.has(k) ? oldest.get(k) : Infinity, t));
  }
  return rows.filter(b => b.end_date > b.start_date
    && new Date(b.synced_at).getTime() >= (oldest.get(String(b.property_id)) || 0) - 10 * 60e3);
}
const otaTaken = async (id, checkin, checkout) => (await otaBlocks([id], checkin, checkout)).length > 0;

// Villas that can't be sold for these nights → why: 'booked' | 'blocked' | 'ota'.
async function busyMap(ids, checkin, checkout) {
  const [bks, blocked, ota] = await Promise.all([
    Booking.find({ property_id: { $in: ids }, status: { $nin: ['cancelled', 'checked_out'] }, checkin: { $lt: checkout }, checkout: { $gt: checkin } }).select('property_id').lean(),
    DatePrice.find({ property_id: { $in: ids }, blocked: true, date: { $gte: checkin, $lt: checkout } }).select('property_id').lean(),
    otaBlocks(ids, checkin, checkout),
  ]);
  const busy = new Map();
  ota.forEach(b => busy.set(String(b.property_id), 'ota'));
  blocked.forEach(b => busy.set(String(b.property_id), 'blocked'));
  bks.forEach(b => busy.set(String(b.property_id), 'booked'));
  return busy;
}

// A booking of ours already on these nights, told in one line for whoever is
// entering another one by hand; null when the villa is free. OTA calendars are
// left out on purpose: an Airbnb booking must still be possible to log.
const SOURCE = { direct: 'StayDekho Direct', airbnb: 'Airbnb', booking_com: 'Booking.com', agoda: 'Agoda', mmt_goibibo: 'MMT / Goibibo', walkin: 'Walk-in' };
async function bookingClash(property_id, checkin, checkout, exceptId) {
  const b = await Booking.findOne({
    ...(exceptId ? { _id: { $ne: exceptId } } : {}), property_id, status: { $ne: 'cancelled' },
    checkin: { $lt: String(checkout).slice(0, 10) }, checkout: { $gt: String(checkin).slice(0, 10) },
  }).sort({ checkin: 1 }).lean();
  if (!b) return null;
  const day = d => new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return `These dates are already booked: ${b.guest_name}${b.booking_no ? ` (#${b.booking_no})` : ''}, ${day(b.checkin)} to ${day(b.checkout)}, ${SOURCE[b.platform] || 'Direct'}, ${b.status.replace('_', ' ')}. Cancel that booking first, or change the dates.`;
}

module.exports = { bookingClash, MAX_NIGHTS, nightsBetween, priceStay, quoteStay, busyMap, otaBlocks, otaTaken };
