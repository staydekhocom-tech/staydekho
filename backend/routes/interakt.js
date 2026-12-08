// ╔══════════════════════════════════════════════════════╗
// ║  WhatsApp Inbox — admin APIs + Interakt webhook         ║
// ║  Mounted at /api/wa (and /api/interakt for old links +  ║
// ║  the webhook URL already saved in Interakt).            ║
// ║  Sends go through services/waProvider, so these routes  ║
// ║  don't change when WA_PROVIDER flips to meta.           ║
// ╚══════════════════════════════════════════════════════╝
const router = require('express').Router();
const { WhatsAppLead, WhatsAppMessage } = require('../db/models');
const { protect, adminOnly } = require('../middleware/auth');
const wa = require('../services/waProvider');
const inbox = require('../services/waInbox');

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

async function loadLead(req, res) {
  const lead = await WhatsAppLead.findById(req.params.id).catch(() => null);
  if (!lead) res.status(404).json({ error: 'Lead not found' });
  return lead;
}

function sendResult(res, r) {
  if (r.ok) return res.json({ success: true, id: r.id, status: r.status, provider: r.provider, message: r.message });
  const code = r.error?.code === 'not_configured' ? 500 : 502;
  res.status(code).json({ error: r.error?.detail || r.error?.title || 'Send failed', code: r.error?.code, provider: r.provider });
}

// ── Diagnostics: which provider/number is actually live ──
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

// Recent outbound notification log — shows failures with Meta/Interakt's reason.
router.get('/notifications', protect, adminOnly, async (req, res) => {
  const filter = { kind: 'notification' };
  if (req.query.status) filter.status = req.query.status;
  const rows = await WhatsAppMessage.find(filter).sort({ created_at: -1 }).limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
  res.json(rows.map(withId));
});

router.get('/templates', protect, adminOnly, async (req, res) => {
  const p = req.query.provider ? wa.get(req.query.provider) : wa.active();
  if (!p) return res.status(400).json({ error: 'Unknown provider' });
  const r = await p.listTemplates();
  if (!r.ok) return res.status(502).json({ error: r.error?.detail || 'Could not list templates', provider: p.name });
  res.json({ provider: p.name, templates: r.templates });
});

// ── Leads + threads ──────────────────────────────────────
router.get('/leads', protect, adminOnly, async (req, res) => {
  const leads = await WhatsAppLead.find().sort({ last_msg_at: -1 }).lean();
  res.json(leads.map(withId));
});

router.get('/leads/:id/messages', protect, adminOnly, async (req, res) => {
  const messages = await WhatsAppMessage.find({ lead_id: req.params.id }).sort({ created_at: 1 }).lean();
  res.json(messages.map(withId));
});

router.post('/leads/:id/reply', protect, adminOnly, async (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text is required' });
  const lead = await loadLead(req, res); if (!lead) return;
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin', replyTo: req.body.reply_to }, { type: 'text', text });
  sendResult(res, r);
});

// url must already be hosted (POST /api/uploads/image → Cloudinary).
router.post('/leads/:id/send-media', protect, adminOnly, async (req, res) => {
  const { url, caption, media_type, filename } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  const type = ['image', 'video', 'audio', 'document'].includes(media_type) ? media_type : 'image';
  const lead = await loadLead(req, res); if (!lead) return;
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin' }, { type, url, caption: caption || '', filename });
  sendResult(res, r);
});

// The only thing that reaches a guest outside the 24h window.
router.post('/leads/:id/send-template', protect, adminOnly, async (req, res) => {
  const { template_name, language, params, header, buttons } = req.body;
  if (!template_name) return res.status(400).json({ error: 'template_name is required' });
  const lead = await loadLead(req, res); if (!lead) return;
  const body = Array.isArray(params) ? params.filter(p => p !== '') : [];
  const r = await inbox.deliver({ lead, kind: 'chat', sender: req.user?.name || 'admin' },
    { type: 'template', name: template_name, language: language || 'en', body, header, buttons: Array.isArray(buttons) ? buttons : [] });
  sendResult(res, r);
});

router.post('/leads/:id/read', protect, adminOnly, async (req, res) => {
  const lead = await WhatsAppLead.findByIdAndUpdate(req.params.id, { unread: false }, { new: true });
  // Blue ticks on the guest's phone (Meta only; Interakt handles its own).
  if (lead) {
    const last = await WhatsAppMessage.findOne({ lead_id: lead._id, direction: 'inbound', wa_message_id: { $gt: '' } }).sort({ created_at: -1 }).lean();
    if (last && last.provider === 'meta') wa.get('meta').markRead(last.wa_message_id).catch(() => {});
  }
  res.json({ success: true });
});

const VALID_STATUSES = ['new', 'contacted', 'quoted', 'converted', 'lost'];
router.put('/leads/:id/status', protect, adminOnly, async (req, res) => {
  const { status } = req.body;
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  await WhatsAppLead.findByIdAndUpdate(req.params.id, { status });
  res.json({ success: true });
});

router.put('/leads/:id/assign', protect, adminOnly, async (req, res) => {
  await WhatsAppLead.findByIdAndUpdate(req.params.id, { assigned_to: String(req.body.assigned_to || '') });
  res.json({ success: true });
});

router.put('/leads/:id/notes', protect, adminOnly, async (req, res) => {
  await WhatsAppLead.findByIdAndUpdate(req.params.id, { notes: String(req.body.notes || '') });
  res.json({ success: true });
});

module.exports = router;
module.exports.normalizeInteraktMessage = normalizeInteraktMessage;
