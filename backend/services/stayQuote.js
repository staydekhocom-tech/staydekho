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
      .select('property_id start_date end_date synced_at summary').sort({ start_date: 1 }).lean(),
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
// Villas that are the same rooms: the whole house and its floors, by slug
// (slugs never change). A floor taken closes the house, the house taken
// closes every floor; the floors don't affect each other.
const BUILDINGS = [{
  whole: 'kanhaiya-homestay-8bhk-entire-villa-udaipur',
  parts: ['kanhaiya-homestay-4bhk-entire-ground-floor-udaipur', 'kanhaiya-homestay-4bhk-first-floor-suite-udaipur'],
}];
let linkCache = { at: 0, map: new Map() };
// property id → { whole: is it the house?, others: ids it shares rooms with }
async function links() {
  if (Date.now() - linkCache.at < 60e3) return linkCache.map;
  const rows = await Property.find({ slug: { $in: BUILDINGS.flatMap(b => [b.whole, ...b.parts]) } }).select('slug').lean();
  const id = slug => rows.find(r => r.slug === slug)?._id, map = new Map();
  for (const b of BUILDINGS) {
    const w = id(b.whole), parts = b.parts.map(id).filter(Boolean);
    if (!w || !parts.length) continue;
    map.set(String(w), { whole: true, others: parts });
    parts.forEach(x => map.set(String(x), { whole: false, others: [w] }));
  }
  linkCache = { at: map.size ? Date.now() : 0, map };
  return map;
}

// Airbnb's own reservations say "Reserved"; this one is only a closed night,
// often our own calendar coming back.
const airbnbClosed = b => /airbnb \(not available\)/i.test(b.summary || '');
const nextDay = d => new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);

// Nights these villas lose because of the other side of their building.
// A closed night is only trusted upwards: a blocked floor closes the house, but
// a blocked house (usually blocked because one floor is taken) must not close
// the floor that is still free. forExport = real reservations only.
async function linkedStays(ids, from, to, { forExport } = {}) {
  const map = await links(), out = [];
  for (const id of new Set(ids.map(String))) {
    const l = map.get(id);
    if (!l) continue;
    const parts = l.whole ? l.others : map.get(String(l.others[0])).others;
    const stays = who => Booking.find({ property_id: { $in: who }, status: { $nin: ['cancelled', 'checked_out'] }, checkout: { $gt: from }, ...(to ? { checkin: { $lt: to } } : {}) }).select('property_id checkin checkout').lean();
    const [booked, partBooked, ota, partOta, partBlocked] = await Promise.all([
      stays(l.others), l.whole ? [] : stays(parts), otaBlocks(l.others, from, to), l.whole ? [] : otaBlocks(parts, from, to),
      forExport ? [] : DatePrice.find({ property_id: { $in: parts }, blocked: true, date: { $gte: from, ...(to ? { $lt: to } : {}) } }).select('property_id date').lean(),
    ]);
    const add = (via, start, end, why, key) => out.push({ property_id: id, via: String(via), start, end, why, key });
    booked.forEach(b => add(b.property_id, b.checkin, b.checkout, 'booked', `l${b._id}`));
    // Other sites don't say whether a closed night is a reservation; one that a
    // floor's own calendar explains is only an echo of that floor.
    const echo = b => partBooked.some(x => x.checkin < b.end_date && x.checkout > b.start_date)
      || partOta.some(x => x.start_date < b.end_date && x.end_date > b.start_date)
      || partBlocked.some(x => x.date >= b.start_date && x.date < b.end_date);
    ota.filter(b => !((forExport || !l.whole) && airbnbClosed(b)) && (l.whole || /^reserved/i.test(b.summary || '') || !echo(b)))
      .forEach(b => add(b.property_id, b.start_date, b.end_date, 'ota', `lx${b._id}`));
    if (l.whole) partBlocked.forEach(b => add(b.property_id, b.date, nextDay(b.date), 'blocked', `lb${b._id}`));
  }
  return out;
}

// Taken by something other than our own bookings and blocked dates of this villa.
const otaTaken = async (id, checkin, checkout) =>
  (await otaBlocks([id], checkin, checkout)).length > 0 || (await linkedStays([id], checkin, checkout)).length > 0;

// Villas that can't be sold for these nights → why: 'booked' | 'blocked' | 'ota'.
async function busyMap(ids, checkin, checkout) {
  const [bks, blocked, ota, linked] = await Promise.all([
    Booking.find({ property_id: { $in: ids }, status: { $nin: ['cancelled', 'checked_out'] }, checkin: { $lt: checkout }, checkout: { $gt: checkin } }).select('property_id').lean(),
    DatePrice.find({ property_id: { $in: ids }, blocked: true, date: { $gte: checkin, $lt: checkout } }).select('property_id').lean(),
    otaBlocks(ids, checkin, checkout),
    linkedStays(ids, checkin, checkout),
  ]);
  const busy = new Map();
  linked.forEach(x => busy.set(x.property_id, x.why));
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
  const find = where => Booking.findOne({
    ...(exceptId ? { _id: { $ne: exceptId } } : {}), property_id: where, status: { $ne: 'cancelled' },
    checkin: { $lt: String(checkout).slice(0, 10) }, checkout: { $gt: String(checkin).slice(0, 10) },
  }).sort({ checkin: 1 }).lean();
  let b = await find(property_id), house = '';
  if (!b) {
    const l = (await links()).get(String(property_id));
    b = l && await find({ $in: l.others });
    if (!b) return null;
    house = (await Property.findById(b.property_id).select('name').lean())?.name || 'the same building';
  }
  const day = d => new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const who = `${b.guest_name}${b.booking_no ? ` (#${b.booking_no})` : ''}, ${day(b.checkin)} to ${day(b.checkout)}, ${SOURCE[b.platform] || 'Direct'}, ${b.status.replace('_', ' ')}`;
  return house
    ? `${house} is already booked and shares rooms with this villa: ${who}. Cancel that booking first, or change the dates.`
    : `These dates are already booked: ${who}. Cancel that booking first, or change the dates.`;
}

module.exports = { bookingClash, linkedStays, links, MAX_NIGHTS, nightsBetween, priceStay, quoteStay, busyMap, otaBlocks, otaTaken };
