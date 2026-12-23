// Villa pages at www.staydekho.com/villas/<slug>. Vercel proxies that path
// here; we take the live property.html and put the villa's real title,
// description, canonical and schema into the HTML itself, so Google doesn't
// depend on JavaScript to tell the 15 villas apart.
const router = require('express').Router();
const axios = require('axios');
const { Property, Review } = require('../db/models');

const SITE = 'https://www.staydekho.com';
const TEMPLATE_URL = process.env.SEO_TEMPLATE_URL || `${SITE}/property.html`;
const TTL = 10 * 60e3;
let tpl = { html: '', at: 0 };
let fetcher = url => axios.get(url, { timeout: 8000, responseType: 'text', headers: { 'User-Agent': 'StayDekho-SEO/1.0' } }).then(r => String(r.data));

async function template() {
  if (tpl.html && Date.now() - tpl.at < TTL) return tpl.html;
  try {
    const html = await fetcher(TEMPLATE_URL);
    if (/<head[\s>]/i.test(html) && /<\/head>/i.test(html)) tpl = { html, at: Date.now() };
  } catch (e) { console.error('SEO template fetch failed:', e.message); }
  return tpl.html;  // last good copy if the fetch failed
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shortName = n => String(n || '').split('|')[0].replace(/\s*\bby\s+stay\s*dekho\b/ig, '').replace(/\s+/g, ' ').trim() || 'Villa';
const parseImages = v => { try { const a = JSON.parse(v || '[]'); return a.map(x => (typeof x === 'string' ? x : x?.url)).filter(Boolean); } catch { return []; } };

function seoFor(p, reviews) {
  const name = shortName(p.name);
  const place = String(p.location || 'Udaipur').split(',')[0].trim();
  const pool = /pool/i.test(p.amenities || '');
  const kind = /homestay/i.test(p.name) ? 'Homestay' : /floor|apartment|flat/i.test(p.name) ? 'Stay' : 'Villa';
  const title = `${name} — ${p.beds ? p.beds + 'BHK ' : ''}${pool ? 'Private Pool ' : ''}${kind} in ${place}${p.guests ? ' for ' + p.guests + ' Guests' : ''} | StayDekho`;
  const clean = String(p.description || '').replace(/[*_#`>]/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const description = clean.length > 60 ? clean.slice(0, 155).replace(/\s+\S*$/, '') + '…'
    : `Book ${name}, a private ${p.beds ? p.beds + 'BHK ' : ''}${pool ? 'pool ' : ''}${kind.toLowerCase()} in ${place}${p.guests ? ' for up to ' + p.guests + ' guests' : ''}. Direct booking with StayDekho — best price, no middlemen.`;
  const url = `${SITE}/villas/${p.slug}`;
  const images = parseImages(p.images).slice(0, 6);
  const schema = {
    '@context': 'https://schema.org', '@type': 'LodgingBusiness', name, description, url, image: images,
    priceRange: p.price ? `₹${Number(p.price).toLocaleString('en-IN')}/night` : '₹₹',
    address: { '@type': 'PostalAddress', addressLocality: place, addressRegion: 'Rajasthan', addressCountry: 'IN' },
    ...(p.lat && p.lng ? { geo: { '@type': 'GeoCoordinates', latitude: p.lat, longitude: p.lng } } : {}),
    ...(p.beds ? { numberOfRooms: p.beds } : {}),
    ...(p.checkin_time ? { checkinTime: p.checkin_time } : {}),
    ...(p.checkout_time ? { checkoutTime: p.checkout_time } : {}),
    amenityFeature: String(p.amenities || '').split(',').map(a => a.trim()).filter(Boolean).slice(0, 20).map(a => ({ '@type': 'LocationFeatureSpecification', name: a, value: true })),
  };
  if (reviews.length) schema.aggregateRating = { '@type': 'AggregateRating', ratingValue: (reviews.reduce((s, r) => s + (r.rating || 5), 0) / reviews.length).toFixed(1), reviewCount: reviews.length };
  return { title, description, url, image: images[0] || '', schema };
}

function render(html, p, seo) {
  const meta = (attrRe, val) => { html = html.replace(attrRe, m => m.replace(/content="[^"]*"/, `content="${esc(val)}"`)); };
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(seo.title)}</title>`);
  meta(/<meta[^>]+name="description"[^>]*>/i, seo.description);
  meta(/<meta[^>]+property="og:title"[^>]*>/i, seo.title);
  meta(/<meta[^>]+property="og:description"[^>]*>/i, seo.description);
  meta(/<meta[^>]+property="og:url"[^>]*>/i, seo.url);
  if (seo.image) meta(/<meta[^>]+property="og:image"[^>]*>/i, seo.image);
  html = html.replace(/<link[^>]+rel="canonical"[^>]*>/ig, '');
  // <base>: the page's relative links/scripts (css/, js/, login.html…) must
  // resolve from the site root, not from /villas/.
  const head = `<base href="/">
<link rel="canonical" href="${esc(seo.url)}"/>
<script type="application/ld+json">${JSON.stringify(seo.schema).replace(/</g, '\\u003c')}</script>
<script>window.__SD_PROP_ID=${JSON.stringify(String(p._id))};window.__SD_PROP_SLUG=${JSON.stringify(p.slug)};</script>`;
  return html.replace(/<head([^>]*)>/i, m => `${m}\n${head}`);
}

function htmlHeaders(res, maxAge) {
  // The API's helmet CSP ("default-src 'none'") would block the whole page.
  ['Content-Security-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy', 'Origin-Agent-Cluster'].forEach(h => res.removeHeader(h));
  res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': `public, max-age=${maxAge}`, 'X-Frame-Options': 'SAMEORIGIN' });
}

router.get('/villas/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase().slice(0, 100);
  const p = /^[a-z0-9-]+$/.test(slug) ? await Property.findOne({ slug }).lean() : null;
  if (!p || p.status !== 'Active') {
    htmlHeaders(res, 60);
    return res.status(404).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Villa not found — StayDekho</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font-family:sans-serif;text-align:center;padding:60px 20px"><h2>This villa isn't available</h2><p><a href="${SITE}/listings.html">See all villas &amp; homestays in Udaipur →</a></p></body></html>`);
  }
  const html = await template();
  if (!html) return res.redirect(302, `${SITE}/property.html?id=${p._id}`);
  const reviews = await Review.find({ property_id: p._id }).select('rating').lean().catch(() => []);
  htmlHeaders(res, 300);
  res.send(render(html, p, seoFor(p, reviews)));
});

// GET /seo/whatsapp-catalog.csv — fetched by Meta Commerce Manager on a schedule.
router.get('/whatsapp-catalog.csv', async (req, res) => {
  try {
    const csv = await require('../services/waCatalog').feed();
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Robots-Tag': 'noindex' }).send(csv);
  } catch (e) {
    // An empty 200 would make Meta remove every villa from the catalogue.
    console.error('Catalogue feed failed:', e.message);
    res.status(503).type('text/plain').send('Try again later');
  }
});

module.exports = router;
module.exports._setFetcher = f => { fetcher = f; tpl = { html: '', at: 0 }; };
module.exports.seoFor = seoFor;
