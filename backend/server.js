// Polyfill global crypto (required by MongoDB driver on some Node versions)
if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = require('crypto').webcrypto;
}

require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const helmet    = require('helmet');
const rateLimit = require('express-rate-limit');
const jwt       = require('jsonwebtoken');
const path      = require('path');

// ── MongoDB Connect ───────────────────────────────────
const { connectDB } = require('./db/mongodb');

const app = express();

// Weak/missing signing secret = anyone can forge admin logins. Shout about it.
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('🚨 SECURITY: JWT_SECRET is missing or shorter than 32 characters — set a long random value in Railway.');
}

// ── Trust proxy (Railway/Vercel ke peeche hai) ────────
app.set('trust proxy', 1);

// ── Security & Middleware ─────────────────────────────
const { sanitizeInput, safeEqual } = require('./utils/security');
const { verifyJwt } = require('./middleware/auth');

app.disable('x-powered-by');
app.use(helmet({
  // JSON API: nothing here should ever be framed or run script. The few HTML
  // pages (invoice/payout) set their own stricter CSP in utils/security.js.
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  hsts: { maxAge: 31536000, includeSubDomains: true },
}));
// Only our own sites may call the API from a browser. (No 'null'/file://
// origins, and only this project's Vercel previews — not every *.vercel.app.)
const allowedOrigins = [
  /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  'https://staydekho.com', 'https://www.staydekho.com', /^https:\/\/staydekho[a-z0-9-]*\.vercel\.app$/,
];
if (process.env.FRONTEND_URL)   allowedOrigins.push(process.env.FRONTEND_URL);
if (process.env.FRONTEND_URL_2) allowedOrigins.push(process.env.FRONTEND_URL_2);

app.use(cors({ origin: allowedOrigins, credentials: true }));

// ── Serve uploaded files ──────────────────────────────
app.use('/uploads', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}, express.static(path.join(__dirname, 'uploads')));

// Raw body for Razorpay webhook
app.use('/api/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }));

// Body size by who is asking: anonymous requests get 100 KB (enough for any
// form), signed-in users 25 MB, and staff uploading guest-ID / room photos
// 50 MB. The JWT signature is checked here (cheap, no DB) so nobody can get
// the big limit just by sending a fake Authorization header.
// rawBody is kept only for the Meta webhook (X-Hub-Signature-256 check).
const keepRaw = (req, res, buf) => { if (req.originalUrl.startsWith('/api/whatsapp/webhook')) req.rawBody = buf; };
const jsonSmall   = express.json({ limit: '100kb', verify: keepRaw });
const jsonWebhook = express.json({ limit: '2mb',   verify: keepRaw });
const jsonAuthed  = express.json({ limit: '25mb' });   // WhatsApp inbox media sends
const jsonStaff   = express.json({ limit: '50mb' });
const isWebhook = req => /^\/api\/(whatsapp\/webhook|interakt\/webhook|wa\/webhook)/.test(req.originalUrl);
app.use((req, res, next) => {
  if (isWebhook(req)) return jsonWebhook(req, res, next);
  const h = req.headers.authorization;
  let tok = null;
  if (h && h.startsWith('Bearer ')) { try { tok = verifyJwt(h.slice(7)); } catch { tok = null; } }
  if (!tok) return jsonSmall(req, res, next);
  if (tok.type === 'staff' && req.path.startsWith('/api/staff/')) return jsonStaff(req, res, next);
  return jsonAuthed(req, res, next);
});
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Strip $-operators / __proto__ keys from every body, query and param
// (NoSQL injection + prototype pollution).
app.use(sanitizeInput);

// Rate limiting — general ceiling plus tighter limits on abuse-prone routes.
// (Per-account lockouts for passwords / OTPs / PINs live in the routes.)
const limit = (windowMin, max, msg) => rateLimit({
  windowMs: windowMin * 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
  message: { error: msg || 'Too many requests. Please try again later.' },
});
app.use('/api/auth/send-otp',        limit(15, 8));
app.use('/api/auth/forgot-password', limit(15, 5));
app.use('/api/auth',                 limit(15, 40));
app.use('/api/staff/login',          limit(15, 20));
app.use('/api/contact',              limit(60, 10, 'Too many messages. Please try again later or WhatsApp us.'));
app.use('/api/payments/create-guest-order', limit(15, 20));
const quotePayLimit = limit(15, 20);
app.use('/api/quote', (req, res, next) => /\/pay\/?$/.test(req.path) ? quotePayLimit(req, res, next) : next());
const reviewWriteLimit = limit(60, 15);
app.use('/api/reviews', (req, res, next) => req.method === 'GET' ? next() : reviewWriteLimit(req, res, next));
// Webhooks come from a handful of Meta/Interakt IPs in bursts — a 429 there
// makes them retry and can get the webhook disabled.
// Signed-in people are counted one by one: a whole sales team in one office
// shares an IP, and sending 30 photos alone takes 60 requests.
const signedInId = req => {
  const t = String(req.headers.authorization || '').replace(/^Bearer /, '');
  try { return t ? jwt.verify(t, process.env.JWT_SECRET, { algorithms: ['HS256'] }).id || null : null; } catch { return null; }
};
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000, standardHeaders: true, legacyHeaders: false, skip: isWebhook,
  max: req => (signedInId(req) ? 1500 : 600),
  keyGenerator: req => { const id = signedInId(req); return id ? 'user:' + id : req.ip; },
}));
// (Interakt webhook URL key check lives in routes/interakt.js — INTERAKT_WEBHOOK_TOKEN.)

// Raw JSON API responses should never be indexed as pages — GSC was
// showing api.staydekho.com endpoints as "blocked/forbidden" pages; this
// stops Google from treating them as indexable content in the first place.
// (/api/sitemap.xml is exempt — it's a sitemap file, not page content.)
app.use('/api', (req, res, next) => {
  if (!req.path.startsWith('/sitemap')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

// ── Routes ───────────────────────────────────────────
app.use('/api/auth',          require('./routes/auth'));
app.use('/api/properties',    require('./routes/properties'));
app.use('/api/bookings',      require('./routes/bookings'));
app.use('/api/quote',         require('./routes/quote'));
app.use('/api/payments',      require('./routes/payments'));
app.use('/api/admin',         require('./routes/admin'));
app.use('/api/reels',         require('./routes/reels'));
app.use('/api/reviews',       require('./routes/reviews'));
app.use('/api/wishlist',      require('./routes/wishlist'));
app.use('/api/contact',       require('./routes/contact'));
app.use('/api/uploads',       require('./routes/uploads'));
app.use('/api/site-settings', require('./routes/settings'));
app.use('/api/ical',          require('./routes/ical'));
app.use('/api/guides',        require('./routes/guides'));
app.use('/api/addons',        require('./routes/addons'));
app.use('/api/blog',          require('./routes/blog'));
app.use('/api/operations',    require('./routes/operations'));
app.use('/api/staff',         require('./routes/staff'));
app.use('/api/checkin',       require('./routes/checkin'));
app.use('/api/whatsapp/webhook', require('./routes/whatsappWebhook'));
app.use('/api/wa/broadcasts',  require('./routes/waBroadcast'));
app.use('/api/wa/automations', require('./routes/waAutomations'));
app.use('/api/wa/ai',          require('./routes/waAI'));
app.use('/api/wa/morning',     require('./routes/waMorning'));
app.use('/api/wa/addons',      require('./routes/quoteAddons'));
app.use('/api/interakt',      require('./routes/interakt'));
app.use('/api/wa',            require('./routes/interakt'));
app.use('/api/crm',           require('./routes/crm'));

// ── Public invoice & payout pages (no auth needed) ───
app.use('/',                  require('./routes/invoice'));
// ── Villa pages for Google (Vercel proxies www/villas/* here) ──
app.use('/seo',               require('./routes/seo'));

// ── Dynamic Sitemap ───────────────────────────────────
app.get('/api/sitemap.xml', async (req, res) => {
  const { BlogPost, TravelGuide, Property } = require('./db/models');
  const BASE = 'https://www.staydekho.com';
  const now  = new Date().toISOString().split('T')[0];

  const staticPages = [
    { loc: `${BASE}/`,                   priority: '1.0', changefreq: 'daily'   },
    { loc: `${BASE}/listings.html`,      priority: '0.95', changefreq: 'daily'  },
    { loc: `${BASE}/travel-guide.html`,  priority: '0.8',  changefreq: 'weekly' },
    { loc: `${BASE}/blog.html`,          priority: '0.8',  changefreq: 'weekly' },
    { loc: `${BASE}/about.html`,         priority: '0.6',  changefreq: 'monthly'},
    { loc: `${BASE}/contact.html`,       priority: '0.6',  changefreq: 'monthly'},
    { loc: `${BASE}/how-it-works.html`,  priority: '0.5',  changefreq: 'monthly'},
    { loc: `${BASE}/help.html`,          priority: '0.5',  changefreq: 'monthly'},
    { loc: `${BASE}/cancellation.html`,  priority: '0.4',  changefreq: 'monthly'},
    { loc: `${BASE}/terms.html`,         priority: '0.4',  changefreq: 'monthly'},
  ];

  try {
    const [posts, guides, props] = await Promise.all([
      BlogPost.find({ published: true }).select('slug updated_at published_at').lean(),
      TravelGuide.find({ published: true }).select('slug created_at').lean(),
      Property.find({ status: 'Active' }).select('_id slug updated_at').lean(),
    ]);

    const blogUrls = posts.map(p => ({
      loc: `${BASE}/blog.html?slug=${encodeURIComponent(p.slug)}`,
      lastmod: (p.updated_at || p.published_at || new Date()).toISOString().split('T')[0],
      priority: '0.75', changefreq: 'monthly',
    }));

    const guideUrls = guides.map(g => ({
      loc: `${BASE}/travel-guide.html?slug=${encodeURIComponent(g.slug)}`,
      lastmod: (g.created_at || new Date()).toISOString().split('T')[0],
      priority: '0.75', changefreq: 'monthly',
    }));

    const propUrls = props.map(p => ({
      loc: p.slug ? `${BASE}/villas/${p.slug}` : `${BASE}/property.html?id=${p._id}`,
      lastmod: (p.updated_at || new Date()).toISOString().split('T')[0],
      priority: '0.85', changefreq: 'weekly',
    }));

    const allUrls = [
      ...staticPages.map(u => ({ ...u, lastmod: now })),
      ...propUrls,
      ...blogUrls,
      ...guideUrls,
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls.map(u => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (err) {
    res.status(500).send('<?xml version="1.0"?><error>Sitemap generation failed</error>');
  }
});

// ── Health check ──────────────────────────────────────
app.get('/api/health', (req, res) => {
  const mongoose = require('mongoose');
  res.json({
    status: 'ok',
    time:   new Date().toISOString(),
    db:     mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

// ── 404 ───────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ── Error handler ─────────────────────────────────────
// Client errors (bad JSON, too large, upload rejected) keep a short safe
// message; anything else is logged and answered generically — stack traces
// and internal messages never reach the browser.
app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || (err.name === 'MulterError' ? 400 : 500);
  if (status >= 500) {
    console.error('💥 Unhandled error:', req.method, req.path, err.stack || err);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  const safe = err.type === 'entity.too.large' ? 'Upload too large'
    : err.type === 'entity.parse.failed' ? 'Invalid request body'
    : (err.expose || err.name === 'MulterError' || /only|allowed|file/i.test(err.message || '')) ? err.message
    : 'Bad request';
  res.status(status).json({ error: safe });
});

// ── iCal periodic sync (MongoDB version) ─────────────
if (process.env.ICAL_SYNC_DISABLED !== '1') {
  const axios = require('axios');
  const { IcalSource, IcalBlock } = require('./db/models');
  const { parseCalendar } = require('./services/ical');

  async function runIcalSync() {
    try {
      const sources = await IcalSource.find().lean();
      for (const src of sources) {
        try {
          const r = await axios.get(src.url, { timeout: 15000, responseType: 'text' });
          const events = parseCalendar(r.data || '');
          for (const ev of events) {
            if (!ev.uid || !ev.start || !ev.end) continue;
            await IcalBlock.findOneAndUpdate(
              { property_id: src.property_id, external_uid: ev.uid },
              { source: 'external', summary: ev.summary || '', start_date: ev.start, end_date: ev.end, synced_at: new Date() },
              { upsert: true }
            );
          }
          await IcalSource.findByIdAndUpdate(src._id, { last_synced: new Date(), last_error: null });
        } catch (e) {
          const msg = e.response?.status ? `HTTP ${e.response.status}` : e.message;
          await IcalSource.findByIdAndUpdate(src._id, { last_error: msg });
        }
      }
    } catch (e) { console.error('iCal sync error:', e.message); }
  }

  const intervalMs = Number(process.env.ICAL_SYNC_INTERVAL_MS) || (20 * 60 * 1000); // default 20 min
  setTimeout(runIcalSync, 30 * 1000);
  setInterval(runIcalSync, intervalMs);
}

// ── Auto check-in / check-out by date (IST) ───────────
// confirmed + checkin aa gaya  → checked_in
// checked_in/confirmed + checkout aa gaya → checked_out
async function runAutoStatusUpdate() {
  try {
    const { Booking } = require('./db/models');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD

    const rIn = await Booking.updateMany(
      { status: 'confirmed', checkin: { $lte: today }, checkout: { $gt: today } },
      { $set: { status: 'checked_in' } }
    );
    const rOut = await Booking.updateMany(
      { status: { $in: ['confirmed', 'checked_in'] }, checkout: { $lte: today } },
      { $set: { status: 'checked_out' } }
    );
    if (rIn.modifiedCount || rOut.modifiedCount) {
      console.log(`🔄 Auto-status: ${rIn.modifiedCount} checked-in, ${rOut.modifiedCount} checked-out (${today})`);
    }
  } catch (e) { console.error('Auto-status error:', e.message); }
}
setTimeout(runAutoStatusUpdate, 15 * 1000);           // startup ke 15s baad
setInterval(runAutoStatusUpdate, 60 * 60 * 1000);     // phir har ghante

// ── Start (MongoDB connect karke phir listen) ─────────
const PORT = process.env.PORT || 5000;

const { startScheduler } = require('./services/scheduler');

// Listen first so Railway's healthcheck (/api/health, 30s) passes even when
// the DB connect or the WhatsApp migration is slow. Mongoose buffers queries
// until the connection is up; if the DB never connects we still exit.
app.listen(PORT, () => {
  console.log(`
🚀 StayDekho Backend running on http://localhost:${PORT}`);
  console.log(`📋 Routes: /api/auth, /api/properties, /api/bookings, /api/payments, /api/admin
`);
});

connectDB().then(async () => {
  console.log('🍃 Database: MongoDB Atlas connected');
  try { await require('./services/waMigrate').run(); }
  catch (e) { console.error('WA migrate error (continuing):', e.message); }
  try { const n = await require('./services/propertySlug').ensureAll(); if (n) console.log(`🔗 Villa URLs created for ${n} properties`); }
  catch (e) { console.error('Property slug error (continuing):', e.message); }
  startScheduler();
}).catch(err => {
  console.error('Startup failed:', err);
  process.exit(1);
});
