// ╔══════════════════════════════════════════════════════╗
// ║  Meta WhatsApp Cloud API adapter                       ║
// ║  Env: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID,         ║
// ║       WHATSAPP_WABA_ID (templates), WA_GRAPH_VERSION    ║
// ╚══════════════════════════════════════════════════════╝
const axios = require('axios');
const { normalizePhone } = require('./phone');

const GRAPH = () => `https://graph.facebook.com/${process.env.WA_GRAPH_VERSION || 'v23.0'}`;
const token = () => process.env.WHATSAPP_TOKEN || '';
const phoneId = () => process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const wabaId = () => process.env.WHATSAPP_WABA_ID || '';
const auth = () => ({ headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' } });

const name = 'meta';
const isConfigured = () => !!(token() && phoneId());

function errOf(e) {
  const g = e.response?.data?.error;
  return {
    code: String(g?.code || e.response?.status || ''),
    title: g?.error_user_title || g?.type || 'Meta API error',
    detail: g?.error_data?.details || g?.error_user_msg || g?.message || e.message,
  };
}

async function post(payload) {
  if (!isConfigured()) return { ok: false, error: { code: 'not_configured', title: 'Meta not configured', detail: 'WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing' } };
  try {
    const r = await axios.post(`${GRAPH()}/${phoneId()}/messages`,
      { messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }, auth());
    const m = r.data.messages?.[0] || {};
    // message_status "held_for_quality_assessment" means Meta accepted but is
    // throttling — still "pending", not "sent".
    return { ok: true, id: m.id || '', status: m.message_status === 'held_for_quality_assessment' ? 'pending' : 'sent', raw: r.data };
  } catch (e) {
    return { ok: false, error: errOf(e) };
  }
}

const withContext = (body, replyTo) => (replyTo ? { ...body, context: { message_id: replyTo } } : body);

async function sendText(to, text, { replyTo } = {}) {
  return post(withContext({ to: normalizePhone(to), type: 'text', text: { preview_url: true, body: text } }, replyTo));
}

// type: image | video | audio | document | sticker
async function sendMedia(to, { type, url, caption, filename }, { replyTo } = {}) {
  const media = { link: url };
  if (caption && type !== 'audio' && type !== 'sticker') media.caption = caption;
  if (type === 'document' && filename) media.filename = filename;
  return post(withContext({ to: normalizePhone(to), type, [type]: media }, replyTo));
}

// header: [] of strings, or { type: 'image'|'video'|'document', url, filename }
// buttons: [{ index, sub_type: 'url'|'quick_reply', param }]
async function sendTemplate(to, { name: tpl, language, body = [], header, buttons = [] }) {
  const components = [];
  if (Array.isArray(header) && header.length) {
    components.push({ type: 'header', parameters: header.map(t => ({ type: 'text', text: String(t) })) });
  } else if (header && header.url) {
    const media = { link: header.url };
    if (header.type === 'document' && header.filename) media.filename = header.filename;
    components.push({ type: 'header', parameters: [{ type: header.type, [header.type]: media }] });
  }
  if (body.length) components.push({ type: 'body', parameters: body.map(t => ({ type: 'text', text: String(t) })) });
  for (const b of buttons) {
    components.push({
      type: 'button', sub_type: b.sub_type || 'url', index: String(b.index || 0),
      parameters: [b.sub_type === 'quick_reply' ? { type: 'payload', payload: String(b.param) } : { type: 'text', text: String(b.param) }],
    });
  }
  return post({
    to: normalizePhone(to), type: 'template',
    template: { name: tpl, language: { code: language || process.env.WHATSAPP_LANG || 'en' }, components },
  });
}

// interactive: { type: 'button', body, header?, footer?, buttons: [{id,title}] }
//           or { type: 'list', body, header?, footer?, button, sections: [{title, rows:[{id,title,description}]}] }
async function sendInteractive(to, ix) {
  const obj = { type: ix.type, body: { text: ix.body } };
  if (ix.header) obj.header = { type: 'text', text: ix.header };
  if (ix.footer) obj.footer = { text: ix.footer };
  obj.action = ix.type === 'list'
    ? { button: ix.button || 'Options', sections: ix.sections }
    : { buttons: ix.buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.title } })) };
  return post({ to: normalizePhone(to), type: 'interactive', interactive: obj });
}

async function markRead(waMessageId) {
  if (!isConfigured() || !waMessageId) return { ok: false };
  try {
    await axios.post(`${GRAPH()}/${phoneId()}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: waMessageId }, auth());
    return { ok: true };
  } catch (e) { return { ok: false, error: errOf(e) }; }
}

async function listTemplates() {
  if (!token() || !wabaId()) return { ok: false, error: { code: 'not_configured', detail: 'WHATSAPP_WABA_ID / WHATSAPP_TOKEN missing' } };
  try {
    const out = [];
    let url = `${GRAPH()}/${wabaId()}/message_templates?limit=100&fields=name,status,category,language,components,rejected_reason`;
    while (url && out.length < 1000) {
      const r = await axios.get(url, auth());
      out.push(...(r.data.data || []));
      url = r.data.paging?.next || null;
    }
    return { ok: true, templates: out.map(t => ({ name: t.name, language: t.language, status: t.status, category: t.category, components: t.components, rejected_reason: t.rejected_reason })) };
  } catch (e) { return { ok: false, error: errOf(e) }; }
}

// def: { name, category, language, components } — Meta's own template shape.
async function createTemplate(def) {
  if (!token() || !wabaId()) return { ok: false, error: { code: 'not_configured', detail: 'WHATSAPP_WABA_ID / WHATSAPP_TOKEN missing' } };
  try {
    const r = await axios.post(`${GRAPH()}/${wabaId()}/message_templates`, def, auth());
    return { ok: true, id: r.data.id, status: r.data.status };
  } catch (e) { return { ok: false, error: errOf(e) }; }
}

// Inbound media only arrives as an id; the URL it resolves to needs our
// token too, so the caller must download bytes here and re-host them.
async function downloadMedia(mediaId) {
  const meta = await axios.get(`${GRAPH()}/${mediaId}`, auth());
  const bin = await axios.get(meta.data.url, { headers: { Authorization: `Bearer ${token()}` }, responseType: 'arraybuffer' });
  return { buffer: Buffer.from(bin.data), mime: meta.data.mime_type || bin.headers['content-type'] || '' };
}

async function status() {
  if (!isConfigured()) return { provider: name, configured: false };
  try {
    const r = await axios.get(`${GRAPH()}/${phoneId()}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status,name_status,platform_type,throughput`, auth());
    return { provider: name, configured: true, ok: true, phone: r.data, waba_id_set: !!wabaId() };
  } catch (e) {
    return { provider: name, configured: true, ok: false, error: errOf(e) };
  }
}

module.exports = { name, canQuote: true, isConfigured, sendText, sendMedia, sendTemplate, sendInteractive, markRead, listTemplates, createTemplate, downloadMedia, status };
