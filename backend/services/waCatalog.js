// Product feed for the WhatsApp catalogue. Meta Commerce Manager fetches it on a
// schedule, so villas are edited in our admin only, never in Meta.
// Public: only what the villa page already shows, never owner/caretaker details.
const { Property } = require('../db/models');

const SITE = 'https://www.staydekho.com';
const COLS = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'additional_image_link', 'brand', 'product_type', 'custom_label_0', 'custom_label_1', 'custom_label_2'];
const MAX_EXTRA_IMAGES = 10;

const parse = v => { try { const a = Array.isArray(v) ? v : JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const textOf = x => (typeof x === 'string' ? x : x?.text || x?.name || x?.title || '').trim();
// Meta rejects items with contact numbers in the text.
const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/[*_#`>]/g, '').replace(/(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, '')
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const shortName = n => String(n || '').split('|')[0].replace(/\s*\bby\s+stay\s*dekho\b/ig, '').replace(/\s+/g, ' ').trim();
const time = t => String(t || '').replace(/^(\d{1,2}):?\s*([AP]M)/i, '$1:00 $2').trim();

function image(x) {
  const url = typeof x === 'string' ? x : x?.url || '';
  if (!/^https:\/\//.test(url)) return '';
  // Square, as WhatsApp shows it. Commas are encoded because the extra-images
  // column is itself a comma-separated list.
  return url.replace(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)/, '$1c_fill%2Cg_auto%2Cw_1080%2Ch_1080%2Cf_jpg%2Cq_auto:good/').replace(/,/g, '%2C');
}

function item(p) {
  const images = [...new Set(parse(p.images).map(image).filter(Boolean))];
  if (!p.slug || !images.length || !(p.price > 0)) return null;
  const amenities = (Array.isArray(p.amenities) ? p.amenities : String(p.amenities || '').split(',')).map(a => a.trim()).filter(Boolean);
  const pool = amenities.some(a => /pool/i.test(a)) && !amenities.every(a => !/pool/i.test(a) || /pool table/i.test(a));
  const place = String(p.location || 'Udaipur').split(',')[0].trim();
  const name = shortName(p.name), plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  const rules = parse(p.rules).map(textOf).filter(Boolean);
  const near = parse(p.nearby_attractions).map(a => [textOf(a), a?.distance].filter(Boolean).join(' - ')).filter(Boolean);
  const section = (title, rows) => (rows.length ? `${title}\n${rows.map(r => '• ' + r).join('\n')}` : '');
  const description = [
    [p.beds && plural(p.beds, 'bedroom'), p.bathrooms && plural(p.bathrooms, 'bathroom'), p.guests > 1 && `up to ${p.guests} guests`, place].filter(Boolean).join(' · '),
    'Price shown is the base price per night, plus GST. It changes with your dates, so message us your dates for the exact total.',
    clean(p.description),
    section('Amenities', amenities.map(clean)),
    `Check-in: ${time(p.checkin_time)}\nCheck-out: ${time(p.checkout_time)}`,
    section('House rules', rules.map(clean)),
    section('Nearby', near.map(clean)),
  ].filter(Boolean).join('\n\n').slice(0, 5000);
  return {
    id: String(p._id || p.id),
    title: [name, /\d\s*bhk/i.test(name) || !p.beds ? '' : `${p.beds}BHK`].filter(Boolean).join(' - ').slice(0, 150),
    description, availability: 'in stock', condition: 'new', price: `${Number(p.price).toFixed(2)} INR`,
    link: `${SITE}/villas/${p.slug}`,
    image_link: images[0], additional_image_link: images.slice(1, 1 + MAX_EXTRA_IMAGES).join(','),
    brand: 'StayDekho', product_type: p.beds ? `Villas & Homestays > ${p.beds}BHK` : 'Villas & Homestays',
    custom_label_0: place, custom_label_1: p.beds ? `${p.beds}BHK` : '', custom_label_2: pool ? 'Pool' : 'No pool',
  };
}

// The same clean, public-only fields for the guest quote page.
function details(p) {
  return {
    beds: p.beds, bathrooms: p.bathrooms, sleeps: p.guests, location: String(p.location || 'Udaipur'),
    images: [...new Set(parse(p.images).map(x => (typeof x === 'string' ? x : x?.url || '')).filter(u => /^https:\/\//.test(u)))],
    amenities: String(p.amenities || '').split(',').map(clean).filter(Boolean),
    description: clean(p.description),
    checkin_time: time(p.checkin_time), checkout_time: time(p.checkout_time),
    rules: parse(p.rules).map(textOf).map(clean).filter(Boolean),
    nearby: parse(p.nearby_attractions).map(a => [textOf(a), a?.distance].filter(Boolean).join(' - ')).map(clean).filter(Boolean),
    map_url: /^https:\/\//.test(p.map_url || '') ? p.map_url : '',
  };
}

const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const toCsv = items => [COLS.join(','), ...items.map(i => COLS.map(c => cell(i[c])).join(','))].join('\r\n') + '\r\n';

async function feed() {
  const props = await Property.find({ status: 'Active' }).sort({ created_at: 1 }).lean();
  return toCsv(props.map(item).filter(Boolean));
}

module.exports = { feed, item, details, toCsv, COLS };
