// ╔══════════════════════════════════════════════════════╗
// ║  WhatsApp Inbox — admin APIs + Interakt webhook         ║
// ║  Mounted at /api/wa (and /api/interakt for old links +  ║
// ║  the webhook URL already saved in Interakt).            ║
// ║  Sends go through services/waProvider, so these routes  ║
// ║  don't change when WA_PROVIDER flips to meta.           ║
// ╚══════════════════════════════════════════════════════╝
const router = require('express').Router();
const jwt = require('jsonwebtoken');
const { WhatsAppLead, WhatsAppMessage, WAQuickReply, User, Booking } = require('../db/models');
const { protect, adminOnly, stripBookingMoney, verifyJwt } = require('../middleware/auth');
const leadScore = require('../services/waLeadScore');
const waPush = require('../services/waPush');
const wa = require('../services/waProvider');
const inbox = require('../services/waInbox');
const tpl = require('../services/waTemplates');

// ── Interakt webhook ─────────────────────────────────────
// Interakt doesn't document a signature we can rely on, so when
// INTERAKT_WEBHOOK_TOKEN is set the URL saved in Interakt must carry it:
//   https://api.staydekho.com/api/interakt/webhook?key=<token>
function interaktPhone(customer = {}) {
  const pn = String(customer.phone_number || customer.phoneNumber || '').replace(/\D/g, '');
  const cc = String(customer.country_code || customer.countryCode || '').replace(/\D/g, '');
  if (!pn) return '';
  return cc && !(pn.startsWith(cc) && pn.length > 10) ? cc + pn : pn;
}

function parseMaybeJson(s) {
  if (typeof s !== 'string' || !s.trim().startsWith('{')) return null;
  try { return JSON.parse(s); } catch { return null; }
}

const INTERAKT_TYPES = {
  text: 'text', image: 'image', video: 'video', audio: 'audio', voice: 'audio', document: 'document',
  sticker: 'sticker', location: 'location', contacts: 'contacts',
  interactivebuttonreply: 'interactive', interactivelistreply: 'interactive', buttonreply: 'button', button: 'button',
};

function normalizeInteraktMessage(body) {
  const customer = body.data?.customer || {};
  const m = body.data?.message || {};
  const type = INTERAKT_TYPES[String(m.message_content_type || 'text').toLowerCase()] || 'unknown';
  const parsed = parseMaybeJson(m.message);
  const n = {
    provider: 'interakt',
    business_phone_id: customer.channel_phone_number || '',
    from: interaktPhone(customer),
    name: customer.traits?.name || customer.full_name || '',
    wa_message_id: m.id || '',
    timestamp: m.received_at_utc ? Date.parse(m.received_at_utc.endsWith('Z') ? m.received_at_utc : m.received_at_utc + 'Z') || Date.now() : Date.now(),
    type,
    text: parsed ? '' : (m.message || m.text || ''),
    referral: m.referral || body.data?.referral,
  };
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(type)) {
    n.media_type = type;
    n.media_url = m.media_url || m.mediaUrl || '';
    n.media_filename = m.file_name || m.fileName || '';
  } else if (type === 'location' && parsed) {
    n.location = { lat: parsed.latitude, lng: parsed.longitude, name: parsed.name || '', address: parsed.address || '' };
    n.text = [parsed.name, parsed.address].filter(Boolean).join(', ');
  } else if (parsed) {
    n.text = parsed.button_reply?.title || parsed.list_reply?.title || parsed.title || parsed.text || parsed.body || '';
  }
  if (!n.text && type === 'unknown') n.text = `Unsupported message (${m.message_content_type || '?'})`;
  return n;
}

router.post('/webhook', async (req, res) => {
  const tok = process.env.INTERAKT_WEBHOOK_TOKEN;
  if (tok && req.query.key !== tok) return res.sendStatus(401);
  res.sendStatus(200);
  try {
    const body = req.body || {};
    const type = String(body.type || '');
    if (type === 'message_received') {
      const n = normalizeInteraktMessage(body);
      if (n.from) await inbox.recordInbound(n);
    } else if (/_(sent|delivered|read|failed)$/.test(type)) {
      // message_api_* (our API sends) and message_campaign_* events.
      const m = body.data?.message || {};
      const status = type.match(/_(sent|delivered|read|failed)$/)[1];
      const updated = await inbox.applyStatus({
        wa_message_id: m.id, status,
        error: status === 'failed' ? { code: String(m.channel_error_code || ''), title: 'Interakt delivery failed', detail: m.channel_failure_reason || m.message_status || '' } : undefined,
      });
      // A "sent" for an id we never logged = a reply typed in Interakt's own app.
      if (!updated && status === 'sent' && m.chat_message_type !== 'CustomerMessage') {
        const n = normalizeInteraktMessage(body);
        if (n.from && (n.text || n.media_url)) await inbox.recordEcho({ to: n.from, text: n.text, type: n.type, media_url: n.media_url, wa_message_id: n.wa_message_id, provider: 'interakt' });
      }
    } else if (/echo/i.test(type)) {
      const n = normalizeInteraktMessage(body);
      if (n.from) await inbox.recordEcho({ to: n.from, text: n.text, type: n.type, media_url: n.media_url, wa_message_id: n.wa_message_id, provider: 'interakt' });
    } else {
      console.log('ℹ️ Unhandled Interakt webhook type:', type, JSON.stringify(body).slice(0, 500));
    }
  } catch (e) {
    console.error('Interakt webhook processing error:', e.message);
  }
});

// .lean() skips the schema's toJSON transform — add the string id back.
const withId = doc => ({ ...doc, id: doc._id.toString() });
const isAdmin = req => req.user?.role === 'admin';

// Team permission per inbox: 'whatsapp' = Leads Inbox, 'wa_guests' = Guest Messages.
const LINE_PERM = { leads: 'whatsapp', guests: 'wa_guests' };
function userLines(user) {
  if (user?.role === 'admin') return ['leads', 'guests'];
  if (user?.role !== 'team') return [];
  return Object.keys(LINE_PERM).filter(l => user.permissions?.includes(LINE_PERM[l]));
}
const canWa = (req, res, next) => (userLines(req.user).length ? next() : res.status(403).json({ error: 'Access required: whatsapp' }));

// Team members see chats assigned to them plus unassigned ones, only in the
// inboxes they have access to; admins see all.
function visibleFilter(req) {
  if (isAdmin(req)) return {};
  return { line: { $in: userLines(req.user) }, $or: [{ assigned_to_id: req.user._id }, { assigned_to_id: null }] };
}
function canSeeAs(user, lead) {
  if (user?.role === 'admin') return true;
  return userLines(user).includes(lead.line || 'leads')
    && (!lead.assigned_to_id || String(lead.assigned_to_id) === String(user._id));
}
const canSee = (req, lead) => canSeeAs(req.user, lead);
router.helpers = { canWa, canSee, userLines };

// Score is recomputed on every read so it decays as a lead goes quiet.
function present(req, lead) {
  const base = lead.toObject ? lead.toObject() : { ...lead };
  const o = base._id ? withId(base) : base;
  Object.assign(o, (({ score, temp, reasons }) => ({ score, temp, reasons }))(leadScore.score(o)));
  if (!isAdmin(req)) { delete o.quote_amount; delete o.assign_missed; }
  return o;
}

async function loadLead(req, res) {
  const lead = await WhatsAppLead.findById(req.params.id).catch(() => null);
  if (!lead || !canSee(req, lead)) { res.status(404).json({ error: 'Lead not found' }); return null; }
  return lead;
}

function emitLead(lead) {
  inbox.events.emit('lead', { lead: lead.toJSON ? lead.toJSON() : lead });
}

function sendResult(res, r) {
  if (r.ok) return res.json({ success: true, id: r.id, status: r.status, provider: r.provider, message: r.message });
  const code = r.error?.code === 'not_configured' ? 500 : 502;
  res.status(code).json({ error: r.error?.detail || r.error?.title || 'Send failed', code: r.error?.code, provider: r.provider, message: r.message });
}

const WINDOW_MS = 24 * 3600e3;
function windowClosed(lead) {
  return lead.last_inbound_at && Date.now() - new Date(lead.last_inbound_at).getTime() > WINDOW_MS;
}

// Leads created before the tracking fields existed get them filled in once
// from their message history, so old chats score and sort correctly too.
let backfillDone = false;
async function backfillOnce() {
  if (backfillDone) return;
  backfillDone = true;
  const stale = await WhatsAppLead.find({ first_inbound_at: null }).limit(5000);
  for (const lead of stale) {
    const msgs = await WhatsAppMessage.find({ lead_id: lead._id, kind: { $nin: ['notification', 'broadcast'] } }).sort({ created_at: 1 }).lean();
    const ins = msgs.filter(m => m.direction === 'inbound');
    const outs = msgs.filter(m => m.direction === 'outbound');
    if (!ins.length) continue;
    lead.first_inbound_at = ins[0].created_at;
    lead.last_inbound_at = lead.last_inbound_at || ins[ins.length - 1].created_at;
    lead.msgs_in = ins.length; lead.msgs_out = outs.length;
    const firstReply = outs.find(o => o.created_at > ins[0].created_at);
    if (firstReply) lead.first_reply_at = firstReply.created_at;
    const last = msgs[msgs.length - 1];
    lead.awaiting_since = last.direction === 'inbound'
      ? (ins.filter(m => !outs.some(o => o.created_at > m.created_at))[0]?.created_at || last.created_at)
      : null;
    for (const m of ins) leadScore.applySignals(lead, leadScore.extract(m.text, new Date(m.created_at)));
    await lead.save().catch(() => {});
  }
}

// ── Live updates (Server-Sent Events) ────────────────────
// EventSource can't send headers, so the client first swaps its login for a
// 2-minute, stream-only ticket (POST /stream-ticket) and puts THAT in the URL.
// The real login token never appears in a URL, log or browser history.
router.post('/stream-ticket', protect, (req, res) => {
  const ticket = jwt.sign(
    { id: req.user.id, tv: req.user.token_version || 0, purpose: 'wa-stream' },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '2m' }
  );
  res.json({ ticket });
});

router.get('/stream', async (req, res) => {
  let user;
  try {
    const decoded = verifyJwt(String(req.query.ticket || ''));
    if (decoded.purpose !== 'wa-stream') throw new Error('not a stream ticket');
    const u = await User.findById(decoded.id).select('role permissions token_version').lean();
    if (u && (decoded.tv || 0) === (u.token_version || 0)) user = u;
  } catch { /* fallthrough */ }
  if (!user || !userLines(user).length) return res.sendStatus(401);

  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 4000\n\n');
  const visible = async (leadId, lead) => {
    if (user.role === 'admin') return true;
    const l = lead || (leadId ? await WhatsAppLead.findById(leadId).select('assigned_to_id line').lean() : null);
    return !!l && canSeeAs(user, l);
  };
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const onMessage = async d => {
    if (!d.lead) return;  // notifications to non-chat numbers
    if (!(await visible(null, d.lead))) return;
    send('message', { lead: present({ user }, d.lead), message: d.message });
  };
  const onStatus = async d => { if (d.lead_id && await visible(d.lead_id)) send('status', d); };
  const onUpdate = async d => { if (d.lead_id && await visible(d.lead_id)) send('update', d); };
  const onLead = async d => { if (await visible(null, d.lead)) send('lead', { lead: present({ user }, d.lead) }); else send('lead-hidden', { id: String(d.lead._id || d.lead.id) }); };
  inbox.events.on('message', onMessage);
  inbox.events.on('status', onStatus);
  inbox.events.on('update', onUpdate);
  inbox.events.on('lead', onLead);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    inbox.events.off('message', onMessage);
    inbox.events.off('status', onStatus);
    inbox.events.off('update', onUpdate);
    inbox.events.off('lead', onLead);
  });
});

// ── Diagnostics (admin) ──────────────────────────────────
router.get('/health', protect, adminOnly, async (req, res) => {
  const s = await wa.status();
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const agg = await WhatsAppMessage.aggregate([
    { $match: { direction: 'outbound', created_at: { $gte: since } } },
    { $group: { _id: { kind: '$kind', provider: '$provider', status: '$status' }, n: { $sum: 1 } } },
  ]);
  s.last7d = agg.map(a => ({ ...a._id, count: a.n }));
  res.json(s);
});

router.get('/notifications', protect, adminOnly, async (req, res) => {
  const filter = { kind: 'notification' };
  if (req.query.status) filter.status = req.query.status;
  const rows = await WhatsAppMessage.find(filter).sort({ created_at: -1 }).limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
  res.json(rows.map(withId));
});

router.get('/templates', protect, canWa, async (req, res) => {
  // A template only works from the WABA it was approved on, so pick by the chat's line.
  const p = req.query.provider ? wa.get(req.query.provider) : tpl.providerFor(req.query.line);
  if (!p) return res.status(400).json({ error: 'Unknown provider' });
  const r = await p.listTemplates();
  if (!r.ok) return res.status(502).json({ error: r.error?.detail || 'Could not list templates', provider: p.name });
  res.json({ provider: p.name, templates: r.templates });
});

// ── Templates manager (admin) ───────────────────────────
const tplErr = (res, e) => res.status(e.status || 500).json({ error: e.message });
router.get('/tpl', protect, adminOnly, async (req, res) => {
  try { res.json(await tpl.listAll({ fresh: req.query.fresh === '1' })); } catch (e) { tplErr(res, e); }
});
router.post('/tpl', protect, adminOnly, async (req, res) => {
  try { res.json(await tpl.create(req.body || {})); } catch (e) { tplErr(res, e); }
});
router.put('/tpl/vars', protect, adminOnly, async (req, res) => {
  try { res.json({ mapping: await tpl.saveVars(String(req.body?.id || ''), req.body?.mapping) }); } catch (e) { tplErr(res, e); }
});
router.post('/tpl/preview', protect, adminOnly, async (req, res) => {
  try { res.json(await tpl.preview(req.body?.id, req.body?.key, req.body?.mapping)); } catch (e) { tplErr(res, e); }
});

// People a chat can be assigned to.
router.get('/agents', protect, canWa, async (req, res) => {
  const users = await User.find({ $or: [{ role: 'admin' }, { role: 'team', permissions: { $in: Object.values(LINE_PERM) } }] }).select('name email role permissions').lean();
  res.json(users.map(u => ({ id: String(u._id), name: u.name || u.email, role: u.role, lines: userLines(u) })));
});

router.get('/me', protect, canWa, (req, res) => {
  res.json({ id: String(req.user._id), name: req.user.name, role: req.user.role, lines: userLines(req.user) });
});

// ── Leads + threads ──────────────────────────────────────
router.get('/leads', protect, canWa, async (req, res) => {
  await backfillOnce().catch(e => console.error('WA backfill error:', e.message));
  const filter = visibleFilter(req);
  if (['leads', 'guests'].includes(req.query.line)) filter.line = req.query.line;
  const leads = await WhatsAppLead.find(filter).sort({ last_msg_at: -1 }).limit(3000).lean();
  res.json(leads.map(l => present(req, l)));
});

router.get('/leads/:id', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  res.json(present(req, lead));
});

router.get('/leads/:id/messages', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  const messages = await WhatsAppMessage.find({ lead_id: lead._id }).sort({ created_at: 1 }).limit(2000).lean();
  res.json(messages.map(withId));
});

router.post('/leads/:id/reply', protect, canWa, async (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text is required' });
  const lead = await loadLead(req, res); if (!lead) return;
  if (windowClosed(lead)) return res.status(409).json({ error: '24-hour window closed — only an approved template can reach this guest now.', code: 'window_closed' });
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin', replyTo: req.body.reply_to }, { type: 'text', text });
  if (r.ok) emitLead(lead);
  sendResult(res, r);
});

const waMedia = require('../services/waMedia');
const sendUpload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
router.post('/upload', protect, canWa, (req, res, next) => sendUpload.single('file')(req, res, e => {
  if (e) return res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'File is too big (max 25 MB)' : e.message });
  next();
}), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  try { res.json(await waMedia.uploadForSend(req.file.buffer, req.file.originalname)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Public on purpose: Meta/Interakt download the file from here when sending.
// The link is HMAC-signed, expires, and only resolves our own Cloudinary files.
router.get(['/f/:token', '/f/:token/:name'], async (req, res) => {
  const d = waMedia.readFileToken(req.params.token);
  if (!d) return res.status(404).end();
  try {
    const f = await waMedia.openFile(d.u);
    res.set({ 'Content-Type': d.m || f.contentType || 'application/octet-stream', 'Cache-Control': 'private, no-store' });
    if (f.length) res.set('Content-Length', f.length);
    f.stream.pipe(res);
  } catch (e) { res.status(502).end(); }
});

// url must already be hosted (POST /api/wa/upload → Cloudinary).
router.post('/leads/:id/send-media', protect, canWa, async (req, res) => {
  const { url, caption, media_type, filename, mime, reply_to, retry_of } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  const type = ['image', 'video', 'audio', 'document'].includes(media_type) ? media_type : 'image';
  const lead = await loadLead(req, res); if (!lead) return;
  if (windowClosed(lead)) return res.status(409).json({ error: '24-hour window closed — send a template instead.', code: 'window_closed' });
  const send_url = type === 'document' && waMedia.parseCloudinaryUrl(url)
    ? waMedia.signFileLink(process.env.API_URL || `${req.protocol}://${req.get('host')}`, url, mime, filename) : undefined;
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin', replyTo: reply_to }, { type, url, send_url, mime: mime || '', caption: caption || '', filename });
  if (r.ok) emitLead(lead);
  // The new attempt has its own row, sent or failed, so it replaces the old one.
  if (r.message) await inbox.dropFailed(lead._id, retry_of).catch(() => {});
  sendResult(res, r);
});

router.post('/leads/:id/send-template', protect, canWa, async (req, res) => {
  const { template_name, language, params, header, buttons } = req.body;
  if (!template_name) return res.status(400).json({ error: 'template_name is required' });
  const lead = await loadLead(req, res); if (!lead) return;
  const body = Array.isArray(params) ? params.filter(p => p !== '') : [];
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin' },
    { type: 'template', name: template_name, language: language || 'en', body, header, buttons: Array.isArray(buttons) ? buttons : [] });
  if (r.ok) emitLead(lead);
  sendResult(res, r);
});

router.post('/leads/:id/read', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  // An admin looking in on someone else's chat must not hide it from them.
  if (isAdmin(req) && lead.assigned_to_id && String(lead.assigned_to_id) !== String(req.user._id)) return res.json({ success: true, silent: true });
  if (lead.unread) { lead.unread = false; await lead.save(); emitLead(lead); }
  // Blue ticks on the guest's phone (Meta only; Interakt handles its own).
  const last = await WhatsAppMessage.findOne({ lead_id: lead._id, direction: 'inbound', wa_message_id: { $gt: '' } }).sort({ created_at: -1 }).lean();
  if (last && last.provider === 'meta') wa.get('meta').markRead(last.wa_message_id).catch(() => {});
  res.json({ success: true });
});

// Inbox files (PDFs etc.) open through here, behind login: the public
// Cloudinary link is blocked for PDFs and shouldn't be shareable anyway.
router.get('/media/:msgId', protect, canWa, async (req, res) => {
  const msg = await WhatsAppMessage.findById(req.params.msgId).catch(() => null);
  if (!msg || !msg.media_url) return res.status(404).json({ error: 'File not found' });
  const lead = msg.lead_id ? await WhatsAppLead.findById(msg.lead_id).select('assigned_to_id line').lean() : null;
  if (lead ? !canSee(req, lead) : !isAdmin(req)) return res.status(404).json({ error: 'File not found' });
  try {
    const f = await require('../services/waMedia').openFile(msg.media_url);
    const name = (msg.media_filename || `whatsapp-${msg._id}`).replace(/["\\\r\n]/g, '_');
    res.set({
      'Content-Type': msg.media_mime || f.contentType || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, no-store',
    });
    if (f.length) res.set('Content-Length', f.length);
    f.stream.pipe(res);
  } catch (e) {
    console.error('WA media open failed:', msg._id.toString(), e.message);
    res.status(502).json({ error: e.message });
  }
});

// Invoice PDF as a WhatsApp document. Only a booking made with this chat's
// own phone number, so one guest's invoice can't go to another by mistake.
const samePhone = (a, b) => String(a || '').replace(/\D/g, '').slice(-10) === String(b || '').replace(/\D/g, '').slice(-10);
router.post('/leads/:id/send-invoice', protect, canWa, async (req, res) => {
  if (!isAdmin(req) && !req.user.permissions?.includes('bookings')) return res.status(403).json({ error: 'Access required: bookings' });
  const lead = await loadLead(req, res); if (!lead) return;
  if (windowClosed(lead)) return res.status(409).json({ error: '24-hour window closed — the guest has to message first.', code: 'window_closed' });
  if (!require('mongoose').isValidObjectId(req.body?.booking_id)) return res.status(400).json({ error: 'Pick a booking' });
  if (!waMedia.isConfigured()) return res.status(503).json({ error: 'File storage is not configured' });
  try {
    const bk = await Booking.findById(req.body.booking_id).select('guest_phone').lean();
    if (!bk || !samePhone(bk.guest_phone, lead.phone)) return res.status(404).json({ error: "That booking isn't on this guest's phone number" });
    const { buffer, filename, booking } = await require('../services/invoiceDoc').invoicePdf(bk._id);
    const url = await waMedia.upload(buffer, 'document', filename);
    const prop = booking.property_id ? await require('../db/models').Property.findById(booking.property_id).select('name').lean() : null;
    const f = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const caption = `Here's your invoice for ${prop?.name || 'your stay'}, ${f(booking.checkin)}–${f(booking.checkout)} 🧾`;
    const send_url = waMedia.signFileLink(process.env.API_URL || `${req.protocol}://${req.get('host')}`, url, 'application/pdf', filename);
    const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin' }, { type: 'document', url, send_url, mime: 'application/pdf', filename, caption });
    if (r.ok) emitLead(lead);
    sendResult(res, r);
  } catch (e) { console.error('Invoice PDF send failed:', e.message); res.status(e.status || 500).json({ error: e.message }); }
});

// ── Villa quotes (website prices, which are public; discounts admin only) ──
const waQuote = require('../services/waQuote');
const quoteErr = (res, e) => {
  if (!e.status) console.error('Quote failed:', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not make the quote', code: e.code, messages: e.messages });
};
router.get('/quote/options', protect, canWa, async (req, res) => {
  try { res.json(await waQuote.options(req.query)); } catch (e) { quoteErr(res, e); }
});
router.get('/leads/:id/quotes', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  res.json((await waQuote.list(lead._id)).map(withId));
});
router.post('/leads/:id/quote-ready/dismiss', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  const l = await require('../services/waAutoQuote').dismiss(lead._id);
  emitLead(l);
  res.json(present(req, l));
});
router.post('/leads/:id/quote', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  if (windowClosed(lead)) return res.status(409).json({ error: '24-hour window closed — send a template instead.', code: 'window_closed' });
  try {
    const r = await waQuote.send({ lead, input: req.body || {}, user: req.user });
    emitLead(lead);
    res.json({ ...r, lead: present(req, lead) });
  } catch (e) { quoteErr(res, e); }
});

// ── Razorpay payment links (admin only: money) ─────────────
const payLink = require('../services/waPayLink');
router.get('/leads/:id/pay-links', protect, adminOnly, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  try { res.json({ links: await payLink.list(lead._id), default_message: payLink.DEFAULT_MSG }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post('/leads/:id/pay-link', protect, adminOnly, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  if (windowClosed(lead)) return res.status(409).json({ error: '24-hour window closed — the guest has to message first.', code: 'window_closed' });
  try {
    const { amount, description, booking_id, hours, message } = req.body || {};
    const r = await payLink.create({ lead, amount, description, booking_id: booking_id || null, hours, message, user: req.user });
    if (r.sent.ok) emitLead(lead);
    res.json({ link: r.link, message: r.sent.message, sent: !!r.sent.ok, error: r.sent.ok ? undefined : (r.sent.error?.detail || 'Link created but the WhatsApp message failed — copy the link and send it') });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post('/pay-links/:linkId/cancel', protect, adminOnly, async (req, res) => {
  try { res.json(await payLink.cancel(req.params.linkId)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Bookings made with this chat's phone number — shown beside guest chats.
router.get('/leads/:id/bookings', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  if (!isAdmin(req) && !req.user.permissions?.includes('bookings') && lead.line !== 'guests') return res.json([]);
  const last10 = String(lead.phone).slice(-10);
  if (last10.length < 10) return res.json([]);
  const rows = await Booking.find({ guest_phone: new RegExp(last10.split('').join('\\D*') + '\\D*$') })
    .sort({ checkin: -1 }).limit(10)
    .select('booking_no guest_name checkin checkout guests nights status total_amount amount balance_amount balance_paid platform property_id')
    .populate('property_id', 'name').lean();
  const out = rows.map(b => ({ ...withId(b), property: b.property_id?.name || '', property_id: b.property_id?._id || null }));
  res.json(stripBookingMoney(out, req.user.role));
});

const waSource = require('../services/waSource');
const VALID_STATUSES = ['new', 'contacted', 'quoted', 'converted', 'lost'];

// One endpoint for every editable lead field the side panel exposes.
router.put('/leads/:id', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  const b = req.body || {};
  if (b.status !== undefined) {
    if (!VALID_STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
    lead.status = b.status;
    if (b.status !== 'lost') lead.lost_reason = '';
  }
  if (b.lost_reason !== undefined) lead.lost_reason = String(b.lost_reason).slice(0, 120);
  if (b.name !== undefined) lead.name = String(b.name).slice(0, 80);
  if (b.notes !== undefined) lead.notes = String(b.notes).slice(0, 5000);
  const num = v => (v === '' || v === null ? null : (Number.isFinite(+v) ? +v : undefined));
  if (b.guests !== undefined && num(b.guests) !== undefined) lead.guests = num(b.guests);
  if (b.budget !== undefined && num(b.budget) !== undefined) lead.budget = num(b.budget);
  if (b.quote_amount !== undefined && isAdmin(req) && num(b.quote_amount) !== undefined) lead.quote_amount = num(b.quote_amount);
  if (b.travel_date !== undefined) {
    lead.travel_date = b.travel_date ? new Date(b.travel_date) : null;
    lead.trip_text = b.trip_text !== undefined ? String(b.trip_text).slice(0, 60) : '';
  }
  if (b.follow_up_at !== undefined) {
    lead.follow_up_at = b.follow_up_at ? new Date(b.follow_up_at) : null;
    lead.follow_up_notified = false;
  }
  if (b.source !== undefined) {
    const key = String(b.source || '');
    if (key && !Object.hasOwn(waSource.SOURCES, key)) return res.status(400).json({ error: 'Invalid source' });
    if (key !== (lead.source?.key || '')) lead.source = { key, web: false, detail: '', by: key ? req.user?.name || 'team' : '', at: new Date() };
  }
  if (b.follow_up_note !== undefined) lead.follow_up_note = String(b.follow_up_note).slice(0, 200);
  await lead.save();
  emitLead(lead);
  res.json(present(req, lead));
});

// Back-compat for the old inbox UI.
router.put('/leads/:id/status', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  if (!VALID_STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'Invalid status' });
  lead.status = req.body.status; await lead.save(); emitLead(lead);
  res.json({ success: true });
});
router.put('/leads/:id/notes', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  lead.notes = String(req.body.notes || ''); await lead.save();
  res.json({ success: true });
});

// Admin can assign to anyone; team can only claim an unassigned chat for
// themselves or hand their own chat back.
router.put('/leads/:id/assign', protect, canWa, async (req, res) => {
  const lead = await loadLead(req, res); if (!lead) return;
  const target = req.body.user_id ? String(req.body.user_id) : '';
  if (!isAdmin(req) && target && target !== String(req.user._id)) return res.status(403).json({ error: 'Team members can only assign chats to themselves' });
  if (target) {
    const u = await User.findById(target).select('name email role permissions').lean().catch(() => null);
    if (!u || !userLines(u).includes(lead.line || 'leads')) return res.status(400).json({ error: 'That user has no access to this inbox' });
    lead.assigned_to_id = u._id; lead.assigned_to = u.name || u.email;
    lead.assign_at = new Date(); lead.assign_auto = false; lead.assign_watch = false;
  } else if (req.body.assigned_to !== undefined && isAdmin(req) && !('user_id' in req.body)) {
    lead.assigned_to = String(req.body.assigned_to || ''); lead.assigned_to_id = null;
  } else {
    lead.assigned_to_id = null; lead.assigned_to = '';
  }
  await lead.save();
  emitLead(lead);
  res.json(present(req, lead));
});

// ── Quick replies (/price, /location …) ─────────────────
const DEFAULT_QUICK_REPLIES = [
  { shortcut: 'hi', title: '👋 Greeting', text: "Hi! Thanks for reaching out to StayDekho 🙏 Could you share your check-in & check-out dates and group size? I'll share the best villas for you." },
  { shortcut: 'dates', title: '📅 Ask dates', text: 'Which dates are you planning for, and how many guests will be staying?' },
  { shortcut: 'price', title: '💰 Price', text: 'Sharing the pricing and availability for your dates shortly! Prices depend on dates and group size — weekdays are lighter on the pocket 😊' },
  { shortcut: 'location', title: '📍 Location', text: "We're in Udaipur, Rajasthan 📍 I'll send you the exact location pin of the villa." },
  { shortcut: 'checkin', title: '🕛 Check-in', text: 'Check-in is from 12:00 PM and check-out is by 10:00 AM. Early check-in / late check-out depends on availability — just let us know!' },
  { shortcut: 'book', title: '✅ How to book', text: 'To confirm, we take a 30% advance and the balance is paid at check-in. Shall I send you the payment link?' },
];

// ── auto-reply (admin only) ─────────────────────────────
const autoReply = require('../services/waAutoReply');

router.get('/autoreply', protect, adminOnly, async (req, res) => {
  try { res.json({ ...(await autoReply.getConfig()), night_now: autoReply.isNight(await autoReply.getConfig()) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/autoreply', protect, adminOnly, async (req, res) => {
  try { res.json(await autoReply.saveConfig(req.body || {})); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Sends the (possibly unsaved) message to a number the admin types in, so
// they can see it on their own phone before switching it on for guests.
router.post('/autoreply/test', protect, adminOnly, async (req, res) => {
  const { phone, message } = req.body || {};
  const to = require('../services/waProvider/phone').normalizePhone(phone);
  if (!to) return res.status(400).json({ error: 'Enter a valid phone number' });
  const cfg = await autoReply.getConfig();
  const lead = await WhatsAppLead.findOne({ phone: to }).lean();
  const text = autoReply.messageFor({ ...cfg, message: String(message || cfg.message), night_enabled: false }, lead || { name: req.user.name });
  const r = await inbox.deliver({ to, kind: 'notification', sender: 'auto-reply-test' }, { type: 'text', text });
  if (!r.ok) return res.status(502).json({ error: r.error?.code === 131047 || /24|re-engagement/i.test(r.error?.detail || r.error?.title || '')
    ? 'WhatsApp blocks this message because that number has not messaged our business number in the last 24 hours. Send "hi" to the business number from that phone first, then test again.'
    : (r.error?.detail || r.error?.title || 'Send failed') });
  res.json({ ok: true });
});

// Chats from the last 24h that never got any message from us (e.g. arrived
// before auto-reply was on). Preview first, then send once on purpose.
router.get('/autoreply/catchup', protect, adminOnly, async (req, res) => {
  try {
    const list = await autoReply.catchUpList();
    res.json({ count: list.length, items: list.map(l => ({ id: String(l._id), name: l.name || '', phone_tail: String(l.phone || '').slice(-4), last_message: (l.last_message || '').slice(0, 80), last_inbound_at: l.last_inbound_at })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/autoreply/catchup', protect, adminOnly, async (req, res) => {
  try {
    const exclude = Array.isArray(req.body?.exclude) ? req.body.exclude.map(String) : [];
    const list = (await autoReply.catchUpList()).filter(l => !exclude.includes(String(l._id)));
    if (Number(req.body?.confirm_count) !== list.length) return res.status(409).json({ error: `The list changed (now ${list.length} chats). Check again and confirm.`, count: list.length });
    res.json(await autoReply.catchUpSend(new Date(), exclude));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── auto-assign: split new leads between the team (admin only) ──
const autoAssign = require('../services/waAutoAssign');
router.get('/autoassign', protect, adminOnly, async (req, res) => {
  try { res.json(await autoAssign.overview()); } catch (e) { res.status(500).json({ error: e.message }); }
});
router.put('/autoassign', protect, adminOnly, async (req, res) => {
  try { await autoAssign.saveConfig(req.body || {}); res.json(await autoAssign.overview()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
router.get('/team-report', protect, adminOnly, async (req, res) => {
  try { res.json(await require('../services/waTeamReport').report(req.query.days)); } catch (e) { res.status(500).json({ error: e.message }); }
});
router.get('/source-report', protect, adminOnly, async (req, res) => {
  try { res.json(await waSource.report(req.query.days)); } catch (e) { console.error('Source report:', e.message); res.status(500).json({ error: 'Could not load the report' }); }
});
router.get('/autoassign/old', protect, adminOnly, async (req, res) => {
  try { res.json({ count: await autoAssign.oldCount(req.query.days) }); } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/autoassign/old', protect, adminOnly, async (req, res) => {
  try { res.json(await autoAssign.distributeOld(req.body?.days, req.body?.confirm_count)); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.get('/quick-replies', protect, canWa, async (req, res) => {
  if (!(await WAQuickReply.estimatedDocumentCount())) {
    await WAQuickReply.insertMany(DEFAULT_QUICK_REPLIES.map((q, i) => ({ ...q, sort: i }))).catch(() => {});
  }
  const rows = await WAQuickReply.find().sort({ sort: 1, created_at: 1 }).lean();
  res.json(rows.map(withId));
});

const cleanShortcut = s => String(s || '').toLowerCase().replace(/^\//, '').replace(/[^a-z0-9_-]/g, '').slice(0, 24);
router.post('/quick-replies', protect, adminOnly, async (req, res) => {
  const shortcut = cleanShortcut(req.body.shortcut);
  const text = String(req.body.text || '').trim();
  if (!shortcut || !text) return res.status(400).json({ error: 'shortcut and text are required' });
  try {
    const q = await WAQuickReply.create({ shortcut, title: String(req.body.title || '').slice(0, 40), text, sort: Date.now() % 1e9 });
    res.status(201).json(withId(q.toObject()));
  } catch (e) {
    res.status(e.code === 11000 ? 409 : 500).json({ error: e.code === 11000 ? `/${shortcut} already exists` : e.message });
  }
});
router.put('/quick-replies/:id', protect, adminOnly, async (req, res) => {
  const upd = {};
  if (req.body.shortcut !== undefined) upd.shortcut = cleanShortcut(req.body.shortcut);
  if (req.body.title !== undefined) upd.title = String(req.body.title).slice(0, 40);
  if (req.body.text !== undefined) upd.text = String(req.body.text).trim();
  if (upd.shortcut === '' || upd.text === '') return res.status(400).json({ error: 'shortcut and text cannot be empty' });
  try {
    const q = await WAQuickReply.findByIdAndUpdate(req.params.id, upd, { new: true }).lean();
    if (!q) return res.status(404).json({ error: 'Not found' });
    res.json(withId(q));
  } catch (e) {
    res.status(e.code === 11000 ? 409 : 500).json({ error: e.code === 11000 ? 'Shortcut already exists' : e.message });
  }
});
router.delete('/quick-replies/:id', protect, adminOnly, async (req, res) => {
  await WAQuickReply.findByIdAndDelete(req.params.id);
  res.json({ success: true });
});

// ── Push notifications (installable inbox PWA) ─────────
router.get('/push/key', protect, canWa, async (req, res) => {
  try { res.json({ key: await waPush.publicKey() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/push/subscribe', protect, canWa, async (req, res) => {
  try { await waPush.subscribe(req.user._id, req.body.subscription, req.get('user-agent')); res.json({ success: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/push/unsubscribe', protect, canWa, async (req, res) => {
  if (req.body.endpoint) await waPush.unsubscribe(String(req.body.endpoint));
  res.json({ success: true });
});
router.post('/push/test', protect, canWa, async (req, res) => {
  const n = await waPush.sendTo([req.user._id], { title: '🔔 StayDekho Inbox', body: 'Notifications are working!', tag: 'wa-test', url: '/admin.html#wa' });
  res.json({ sent: n });
});

module.exports = router;
module.exports.normalizeInteraktMessage = normalizeInteraktMessage;
