// ╔══════════════════════════════════════════════════════╗
// ║  Interakt adapter (BSP) — used until the plan expires  ║
// ║  (Mar 2027). Env: INTERAKT_API_KEY                      ║
// ╚══════════════════════════════════════════════════════╝
const axios = require('axios');
const { normalizePhone } = require('./phone');

const SEND_URL = 'https://api.interakt.ai/v1/public/message/';
const TEMPLATES_URL = 'https://api.interakt.ai/v1/public/track/organization/templates';
const key = () => process.env.INTERAKT_API_KEY || '';
const auth = () => ({ headers: { Authorization: `Basic ${key()}`, 'Content-Type': 'application/json' } });

const name = 'interakt';
const isConfigured = () => !!key();

function errOf(e) {
  const d = e.response?.data;
  return { code: String(e.response?.status || ''), title: 'Interakt API error', detail: (d && (d.message || JSON.stringify(d))) || e.message };
}

function recipient(to) {
  const p = normalizePhone(to);
  return p.startsWith('91') && p.length === 12
    ? { countryCode: '+91', phoneNumber: p.slice(2) }
    : { fullPhoneNumber: p };
}

async function post(payload) {
  if (!isConfigured()) return { ok: false, error: { code: 'not_configured', title: 'Interakt not configured', detail: 'INTERAKT_API_KEY missing' } };
  try {
    const r = await axios.post(SEND_URL, payload, auth());
    if (r.data && r.data.result === false) return { ok: false, error: { code: 'rejected', title: 'Interakt rejected', detail: r.data.message || '' } };
    return { ok: true, id: r.data?.id || '', status: 'sent', raw: r.data };
  } catch (e) {
    return { ok: false, error: errOf(e) };
  }
}

// Interakt's public API has no reply-to/context field, so replyTo is dropped
// (waInbox.deliver writes the quoted line into the text instead).
async function sendText(to, text) {
  return post({ ...recipient(to), type: 'Text', data: { message: text } });
}

const TYPE = { image: 'Image', video: 'Video', audio: 'Audio', document: 'Document', sticker: 'Image' };
async function sendMedia(to, { type, url, caption, filename }) {
  // mediaUrl is the documented key; url kept because the earlier inbox code
  // used it and Interakt ignores unknown keys.
  const data = { message: caption || '', mediaUrl: url, url };
  if (filename) data.fileName = filename;
  return post({ ...recipient(to), type: TYPE[type] || 'Image', data });
}

async function sendTemplate(to, { name: tpl, language, body = [], header, buttons = [] }) {
  const template = { name: tpl, languageCode: language || process.env.WHATSAPP_LANG || 'en', bodyValues: body.map(String) };
  if (Array.isArray(header) && header.length) template.headerValues = header.map(String);
  else if (header && header.url) {
    template.headerValues = [header.url];
    if (header.filename) template.fileName = header.filename;
  }
  if (buttons.length) {
    template.buttonValues = {};
    for (const b of buttons) template.buttonValues[String(b.index || 0)] = [String(b.param)];
  }
  return post({ ...recipient(to), type: 'Template', template });
}

async function sendInteractive(to, ix) {
  const obj = { type: ix.type, body: { text: ix.body } };
  if (ix.header) obj.header = { type: 'text', text: ix.header };
  if (ix.footer) obj.footer = { text: ix.footer };
  obj.action = ix.type === 'list'
    ? { button: ix.button || 'Options', sections: ix.sections }
    : { buttons: ix.buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.title } })) };
  return post({ ...recipient(to), type: ix.type === 'list' ? 'InteractiveList' : 'InteractiveButton', data: { message: obj } });
}

// Interakt sends read receipts itself; there's no public endpoint for it.
async function markRead() { return { ok: true, skipped: true }; }

async function listTemplates() {
  if (!isConfigured()) return { ok: false, error: { code: 'not_configured', detail: 'INTERAKT_API_KEY missing' } };
  try {
    const r = await axios.get(`${TEMPLATES_URL}?offset=0&autosubmitted_for=all&approval_status=ALL&language=all`, auth());
    const list = r.data?.results?.templates || r.data?.templates || r.data?.data || [];
    return {
      ok: true,
      templates: list.map(t => ({
        name: t.name, language: t.language, status: t.approval_status || t.status,
        category: t.category, body: t.body, header: t.header_format || t.header,
      })),
    };
  } catch (e) { return { ok: false, error: errOf(e) }; }
}

async function createTemplate() {
  return { ok: false, error: { code: 'unsupported', detail: 'Interakt API cannot create templates — create them in the Interakt dashboard (or switch WA_PROVIDER=meta).' } };
}

async function status() {
  if (!isConfigured()) return { provider: name, configured: false };
  const t = await listTemplates();
  return { provider: name, configured: true, ok: t.ok, templates: t.ok ? t.templates.length : undefined, error: t.ok ? undefined : t.error };
}

module.exports = { name, isConfigured, sendText, sendMedia, sendTemplate, sendInteractive, markRead, listTemplates, createTemplate, status };
