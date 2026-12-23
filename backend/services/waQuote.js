// Villa quotes from the WhatsApp inbox: free villas for the guest's dates at the
// website price, sent as photo + details.
const { Property, DatePrice, WAQuote } = require('../db/models');
const { isIsoDate } = require('../utils/security');
const stay = require('./stayQuote');
const inbox = require('./waInbox');
const quoteLink = require('./quoteLink');

const MAX_VILLAS = 3;
const CAPTION_MAX = 1024;
const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const bad = (msg, status = 400, extra) => Object.assign(new Error(msg), { status, ...extra });
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortName = n => String(n || '').split('|')[0].trim();

function checkTrip({ checkin, checkout, guests }) {
  if (!isIsoDate(checkin) || !isIsoDate(checkout)) throw bad('Pick the check-in and check-out dates');
  if (checkin < todayIST()) throw bad('Check-in date is in the past');
  if (checkout <= checkin) throw bad('Check-out must be after check-in');
  const nights = stay.nightsBetween(checkin, checkout);
  if (nights > stay.MAX_NIGHTS) throw bad(`Quotes are for up to ${stay.MAX_NIGHTS} nights`);
  const n = Number(guests);
  if (!Number.isInteger(n) || n < 1 || n > 200) throw bad('Enter the number of guests');
  return { checkin, checkout, guests: n, nights };
}

function mainImage(p) {
  let raw = []; try { raw = JSON.parse(p.images || '[]'); } catch { /* bad data */ }
  const first = raw[0], url = typeof first === 'string' ? first : first?.url || '';
  // WhatsApp takes JPG/PNG up to 5 MB; Cloudinary makes a fitting JPG.
  return /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(url)
    ? url.replace('/image/upload/', '/image/upload/f_jpg,q_90,w_2048,c_limit/') : '';
}

const HIGHLIGHTS = [[/pool/i, 'Private pool', /private/i, 'Swimming pool'], [/jacuzzi/i, 'Jacuzzi'], [/bonfire/i, 'Bonfire'], [/garden|lawn/i, 'Garden'], [/rooftop/i, 'Rooftop'], [/kitchen/i, 'Kitchen'], [/air condition|\bac\b/i, 'AC'], [/wi-?fi/i, 'WiFi']];
function highlights(p) {
  const list = String(p.amenities || '').split(',').map(a => a.trim());
  return HIGHLIGHTS.map(([re, label, strict, other]) => {
    const hit = list.filter(a => re.test(a));
    if (!hit.length) return '';
    return strict && !hit.some(a => strict.test(a)) ? other : label;
  }).filter(Boolean).slice(0, 4);
}

function buildText(p, trip, q, discount = 0) {
  const total = q.total - discount;
  return [
    `*${shortName(p.name)}* 🏡`,
    `📅 ${day(trip.checkin)} – ${day(trip.checkout)} · ${trip.nights} night${trip.nights > 1 ? 's' : ''} · ${trip.guests} guest${trip.guests > 1 ? 's' : ''}`,
    `🛏️ ${[`${p.beds} bedroom${p.beds > 1 ? 's' : ''}`, ...highlights(p)].join(' · ')}`,
    '',
    discount ? `💰 Special price: *${inr(total)}* (GST included), ${inr(discount)} off` : `💰 Total: *${inr(total)}* (GST included)`,
    `Advance to book: ${inr(Math.round(total * 0.30))}`,
  ].join('\n');
}

async function options(input) {
  const trip = checkTrip(input);
  const props = await Property.find({ status: 'Active' }).lean();
  const ids = props.map(p => p._id);
  const [busy, dps] = await Promise.all([
    stay.busyMap(ids, trip.checkin, trip.checkout),
    DatePrice.find({ property_id: { $in: ids }, date: { $gte: trip.checkin, $lt: trip.checkout }, blocked: false, price: { $ne: null } }).lean(),
  ]);
  const free = [], out = [];
  for (const p of props) {
    const id = String(p._id), base = { id, name: shortName(p.name), sleeps: p.guests, beds: p.beds };
    if (busy.has(id)) { out.push({ ...base, why: busy.get(id) }); continue; }
    if ((p.guests || 0) < trip.guests) { out.push({ ...base, why: 'small' }); continue; }
    let q; try { q = stay.priceStay(p, trip.checkin, trip.checkout, dps.filter(d => String(d.property_id) === id)); }
    catch { out.push({ ...base, why: 'price' }); continue; }
    free.push({ ...base, location: p.location, image: mainImage(p), total: q.total, advance: q.advance, per_person: Math.round(q.total / trip.guests), text: buildText(p, trip, q) });
  }
  free.sort((a, b) => a.sleeps - b.sleeps || a.total - b.total);
  return { trip, free, out, max: MAX_VILLAS };
}

// Everything is checked again before the first message goes out, so a guest
// never gets half a quote because one villa was just booked.
async function prepare(input, isAdmin) {
  const trip = checkTrip(input);
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length || items.length > MAX_VILLAS) throw bad(`Pick 1 to ${MAX_VILLAS} villas`);
  const ids = items.map(i => String(i?.property_id || ''));
  if (ids.some(i => !/^[a-f0-9]{24}$/i.test(i)) || new Set(ids).size !== ids.length) throw bad('Pick the villas again');
  const props = new Map((await Property.find({ _id: { $in: ids }, status: 'Active' }).lean()).map(p => [String(p._id), p]));
  const busy = await stay.busyMap(ids, trip.checkin, trip.checkout);
  const rows = [];
  for (const it of items) {
    const id = String(it.property_id), p = props.get(id);
    if (!p) throw bad('One of the villas is no longer active', 409, { code: 'changed' });
    const name = shortName(p.name);
    if (busy.has(id)) throw bad(`${name} was just booked or blocked for these dates`, 409, { code: 'changed' });
    if ((p.guests || 0) < trip.guests) throw bad(`${name} sleeps only ${p.guests}`);
    const q = await stay.quoteStay(p, trip.checkin, trip.checkout);
    if (Number(it.price) !== q.total) throw bad(`The price of ${name} has changed. Check it again.`, 409, { code: 'changed' });
    const discount = Math.round(Number(it.discount) || 0);
    if (discount && !isAdmin) throw bad('Only an admin can give a discount', 403);
    if (discount < 0 || discount >= q.total) throw bad(`Check the discount for ${name}`);
    const total = q.total - discount;
    const text = String(it.text || '').trim() || buildText(p, trip, q, discount);
    if (text.length > CAPTION_MAX) throw bad(`The message for ${name} is too long`);
    if (!new RegExp(inr(total) + '(?![\\d,])').test(text)) throw bad(`The message for ${name} must show the price ${inr(total)}`);
    rows.push({ p, name, total, discount, text, image: mainImage(p) });
  }
  return { trip, rows };
}

async function send({ lead, input, user }) {
  const { trip, rows } = await prepare(input, user?.role === 'admin');
  const sender = user?.name || 'admin';
  const intro = String(input.intro || '').trim().slice(0, 1000);
  const messages = [];
  if (intro) {
    const r = await inbox.deliver({ lead, kind: 'chat', sender }, { type: 'text', text: intro });
    if (r.message) messages.push(r.message);
    if (!r.ok) throw bad(r.error?.detail || 'Could not send the message', 502, { messages });
  }
  const link = await quoteLink.create({ lead, trip, rows, by: sender });
  let sent = 0; const failed = [];
  for (const r of rows) {
    const res = await inbox.deliver({ lead, kind: 'chat', sender },
      r.image ? { type: 'image', url: r.image, mime: 'image/jpeg', caption: r.text } : { type: 'text', text: r.text });
    if (res.message) messages.push(res.message);
    if (res.ok) sent++; else failed.push({ name: r.name, error: res.error?.detail || 'Not sent' });
    await WAQuote.create({
      lead_id: lead._id, property_id: r.p._id, property_name: r.name, checkin: trip.checkin, checkout: trip.checkout,
      nights: trip.nights, guests: trip.guests, total: r.total, discount: r.discount, sent: res.ok,
      by: sender, by_id: user?._id || null, link_id: link._id,
    }).catch(e => console.error('Quote log failed:', e.message));
  }
  if (sent) {
    // Last, so it is the newest thing in the guest's chat.
    const res = await inbox.deliver({ lead, kind: 'chat', sender }, { type: 'text',
      text: `📋 *Your full quote in one place*\nAll photos, amenities, house rules and total price:\n${quoteLink.urlOf(link)}` });
    if (res.message) messages.push(res.message);
    if (res.ok) await link.updateOne({ sent_at: new Date() });
    else failed.push({ name: 'Quote link', error: res.error?.detail || 'Not sent' });
    lead.guests = trip.guests;
    lead.travel_date = new Date(trip.checkin);
    lead.trip_text = `${day(trip.checkin)} – ${day(trip.checkout)}`;
    if (lead.aq?.key) lead.set(require('./waAutoQuote').CLEAR);
    lead.quote_amount = Math.min(...rows.map(r => r.total));
    if (['new', 'contacted'].includes(lead.status || 'new')) lead.status = 'quoted';
    await lead.save();
  }
  return { sent, failed, messages };
}

async function list(leadId) {
  const rows = await WAQuote.find({ lead_id: leadId, sent: true }).sort({ created_at: -1 }).limit(12).populate('link_id').lean();
  return rows.map(({ link_id: l, ...r }) => ({ ...r, link: l ? { url: quoteLink.urlOf(l), opened_at: l.last_opened_at, opens: l.opens, expired: l.expires_at < new Date(), booked: !!l.booking_id && String(l.booked_property_id) === String(r.property_id) } : null }));
}

module.exports = { options, prepare, send, list, buildText, highlights, mainImage };
