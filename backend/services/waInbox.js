// ╔══════════════════════════════════════════════════════╗
// ║  WhatsApp inbox store — the ONE place that writes       ║
// ║  WhatsAppLead / WhatsAppMessage. Both webhooks          ║
// ║  (Interakt + Meta) and every outbound send go through   ║
// ║  here, so the DB looks the same whichever provider ran. ║
// ╚══════════════════════════════════════════════════════╝
const EventEmitter = require('events');
const { WhatsAppLead, WhatsAppMessage } = require('../db/models');
const wa = require('./waProvider');
const { normalizePhone } = require('./waProvider/phone');
const leadScore = require('./waLeadScore');

// Live-update hook for the admin inbox (SSE/push in Phase 1).
const events = new EventEmitter();
events.setMaxListeners(100);

const STATUS_RANK = { pending: 0, sent: 1, delivered: 2, read: 3 };

// Which inbox a message belongs to. The guest line is the Meta number that
// sends booking notifications (WHATSAPP_PHONE_NUMBER_ID); everything else —
// Interakt today, and the sales number once it moves to Meta — is 'leads'.
function lineFor(provider, businessPhoneId) {
  if (provider !== 'meta') return 'leads';
  const guestId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  return !businessPhoneId || !guestId || businessPhoneId === guestId ? 'guests' : 'leads';
}

function preview(m) {
  if (m.text) return m.text.slice(0, 300);
  switch (m.type) {
    case 'image': return '📷 Photo';
    case 'video': return '🎥 Video';
    case 'audio': return '🎤 Voice message';
    case 'document': return '📄 ' + (m.media_filename || 'Document');
    case 'sticker': return '🙂 Sticker';
    case 'location': return '📍 Location';
    case 'contacts': return '👤 Contact';
    case 'template': return '📋 Template: ' + (m.template_name || '');
    default: return '💬 Message';
  }
}

// n: normalized inbound message (see webhooks for how each provider maps).
async function recordInbound(n) {
  const phone = normalizePhone(n.from);
  if (!phone) return null;
  if (n.wa_message_id && await WhatsAppMessage.exists({ wa_message_id: n.wa_message_id })) return null;

  const at = n.timestamp ? new Date(n.timestamp) : new Date();
  const set = {
    last_message: preview(n), last_direction: 'inbound', unread: true,
    last_msg_at: at, last_inbound_at: at,
  };
  if (n.provider) set.channel = n.provider;
  if (n.business_phone_id) set.business_phone_id = n.business_phone_id;
  const line = lineFor(n.provider, n.business_phone_id);
  let lead = await WhatsAppLead.findOneAndUpdate(
    { phone, line },
    { $set: set, $setOnInsert: { phone, line }, $inc: { msgs_in: 1 } },
    { upsert: true, new: true }
  );
  // First message on this line: pull in the booking notifications we'd
  // already sent them, so the chat shows the full story.
  if (lead.msgs_in === 1) {
    await WhatsAppMessage.updateMany({ lead_id: null, to_phone: phone, kind: { $in: ['notification', 'broadcast'] }, provider: n.provider || '' }, { $set: { lead_id: lead._id } })
      .catch(e => console.error('WA attach notifications failed:', e.message));
  }
  // Don't let a blank profile name wipe a name the admin already has.
  if (n.name && !lead.name) lead.name = n.name;
  if (!lead.first_inbound_at) lead.first_inbound_at = at;
  if (!lead.awaiting_since) lead.awaiting_since = at;
  if (line === 'leads' && !lead.source?.key) {
    const src = require('./waSource').detect(n);
    if (src) lead.source = { ...src, by: 'auto', at };
  }
  leadScore.applySignals(lead, leadScore.extract(n.text));
  // A guest writing back after being marked lost is a lead again.
  if (lead.status === 'lost') lead.status = 'contacted';
  await lead.save();
  await require('./waBroadcast').onInbound({ phone, provider: n.provider || '', text: n.text || '' })
    .catch(e => console.error('WA broadcast reply hook failed:', e.message));

  const msg = await WhatsAppMessage.create({
    lead_id: lead._id, to_phone: phone, direction: 'inbound', kind: 'chat',
    type: n.type || 'text', text: n.text || '',
    media_url: n.media_url || '', media_id: n.media_id || '', media_mime: n.media_mime || '',
    media_filename: n.media_filename || '', media_type: n.media_type || '',
    location: n.location, reply_to: n.reply_to || '',
    sender: 'guest', provider: n.provider || '', wa_message_id: n.wa_message_id || '',
    status: 'received', created_at: at,
  });
  if (msg.media_type) require('./waMedia').rehost(msg).catch(e => console.error('WA media rehost failed:', e.message));
  // Before the push and live update, so only the new owner is alerted.
  lead = await require('./waAutoAssign').assign(lead)
    .catch(e => { console.error('WA auto-assign failed:', e.message); return null; }) || lead;
  require('./waPush').notifyNewMessage(lead, msg).catch(e => console.error('WA push failed:', e.message));
  events.emit('message', { lead: lead.toJSON(), message: msg.toJSON() });
  require('./waAutomations').onInbound(lead, n.text || '').catch(e => console.error('WA keyword reply failed:', e.message));
  return { lead, msg };
}

// A reply typed in the provider's own app (Interakt dashboard) — we only
// learn about it from their echo webhook.
async function recordEcho({ to, text, type, media_url, wa_message_id, provider }) {
  const phone = normalizePhone(to);
  const lead = await WhatsAppLead.findOne({ phone, line: lineFor(provider) });
  if (!lead) return null;
  if (wa_message_id && await WhatsAppMessage.exists({ wa_message_id })) return null;
  const m = { type: type || 'text', text: text || '', media_url: media_url || '' };
  lead.last_message = preview(m); lead.last_direction = 'outbound'; lead.unread = false; lead.last_msg_at = new Date();
  lead.awaiting_since = null; lead.msgs_out = (lead.msgs_out || 0) + 1;
  if (!lead.first_reply_at && lead.first_inbound_at) lead.first_reply_at = new Date();
  if ((lead.status || 'new') === 'new') lead.status = 'contacted';
  await lead.save();
  const msg = await WhatsAppMessage.create({
    lead_id: lead._id, to_phone: phone, direction: 'outbound', kind: 'chat', ...m,
    media_type: ['image', 'video', 'audio', 'document', 'sticker'].includes(m.type) ? m.type : '',
    sender: `${provider}-app`, provider, wa_message_id: wa_message_id || '', status: 'sent', sent_at: new Date(),
  });
  events.emit('message', { lead: lead.toJSON(), message: msg.toJSON() });
  return msg;
}

// Status webhooks arrive out of order (read can beat delivered) — only move
// forward, except "failed" which always wins.
async function applyStatus({ wa_message_id, status, timestamp, error }) {
  if (!wa_message_id || !status) return null;
  const msg = await WhatsAppMessage.findOne({ wa_message_id });
  if (!msg) return null;
  const at = timestamp ? new Date(timestamp) : new Date();
  if (status === 'failed') {
    msg.status = 'failed'; msg.failed_at = at;
    if (error) msg.error = error;
    console.error(`❌ WA FAILED → +${msg.to_phone} | ${msg.template_name || msg.type} | ${error?.code || ''} ${error?.detail || error?.title || ''}`);
  } else if (STATUS_RANK[status] !== undefined) {
    if (msg.status !== 'failed' && (STATUS_RANK[msg.status] ?? -1) < STATUS_RANK[status]) msg.status = status;
    msg[`${status}_at`] = msg[`${status}_at`] || at;
  } else return null;
  await msg.save();
  events.emit('status', { lead_id: msg.lead_id?.toString() || null, message: msg.toJSON() });
  return msg;
}

// Providers without real quoted replies: put the quoted line on top as "> …",
// which WhatsApp shows to the guest as a quote block.
function withQuote(quoted, text, max) {
  const line = preview(quoted).replace(/\s+/g, ' ').trim();
  const out = `> ${line.length > 90 ? line.slice(0, 89).trimEnd() + '…' : line}\n${text || ''}`.trimEnd();
  return out.length > max ? text : out;
}

/**
 * The single outbound path. Sends through a provider and logs the result.
 * opts: { to, lead?, provider?, kind: 'chat'|'notification'|'broadcast', sender, replyTo?, auto?, campaignId? }
 * msg:  { type: 'text', text }
 *     | { type: 'image'|'video'|'audio'|'document'|'sticker', url, caption?, filename? }
 *     | { type: 'template', name, language?, body?, header?, buttons? }
 *     | { type: 'interactive', interactive: {...} }
 */
async function deliver(opts, msg) {
  const to = normalizePhone(opts.to || opts.lead?.phone);
  if (!to) return { ok: false, error: { code: 'no_phone', detail: 'no phone' } };
  const provider = opts.provider || (opts.lead ? wa.forLead(opts.lead) : wa.active());

  // Only a message from this same chat can be quoted.
  const quoted = opts.replyTo && opts.lead
    ? await WhatsAppMessage.findOne({ wa_message_id: String(opts.replyTo), lead_id: opts.lead._id }).lean() : null;
  const replyTo = quoted ? quoted.wa_message_id : '';
  const inText = quoted && !provider.canQuote;

  let result;
  if (msg.type === 'text') result = await provider.sendText(to, inText ? withQuote(quoted, msg.text, 4096) : msg.text, { replyTo });
  else if (msg.type === 'template') result = await provider.sendTemplate(to, msg);
  else if (msg.type === 'interactive') result = await provider.sendInteractive(to, msg.interactive);
  // send_url: a link the provider can fetch (PDFs can't be served publicly
  // from Cloudinary); url stays the stored copy the inbox shows.
  else {
    const caption = inText && !['audio', 'sticker'].includes(msg.type) ? withQuote(quoted, msg.caption, 1024) : msg.caption;
    result = await provider.sendMedia(to, { ...msg, caption, url: msg.send_url || msg.url }, { replyTo });
  }

  const kind = opts.kind || 'chat';
  const lead = opts.lead || (kind === 'notification' ? await WhatsAppLead.findOne({ phone: to, line: lineFor(provider.name) }) : null);
  const record = {
    lead_id: lead?._id || null, to_phone: to, direction: 'outbound', kind, campaign_id: opts.campaignId || null,
    type: msg.type, text: msg.text || msg.caption || msg.interactive?.body || '',
    media_url: msg.url || '', media_filename: msg.filename || '', media_mime: msg.mime || '',
    media_type: ['image', 'video', 'audio', 'document', 'sticker'].includes(msg.type) ? msg.type : '',
    reply_to: replyTo,
    template_name: msg.type === 'template' ? msg.name : '',
    template_params: msg.type === 'template' ? (msg.body || []).map(String) : undefined,
    sender: opts.sender || 'system', provider: provider.name,
    wa_message_id: result.id || '',
    status: result.ok ? (result.status || 'sent') : 'failed',
    sent_at: result.ok ? new Date() : null,
    failed_at: result.ok ? null : new Date(),
    error: result.ok ? undefined : result.error,
  };
  let saved = null;
  try {
    saved = await WhatsAppMessage.create(record);
    // Notifications are logged against an existing chat for history, but
    // shouldn't bump it to the top of the inbox as if someone replied.
    if (lead && kind === 'chat' && result.ok && opts.auto) {
      // The guest still needs a real answer: keep "needs reply", unread and
      // first-reply time untouched so the inbox KPIs stay honest.
      lead.last_message = preview(record); lead.last_direction = 'outbound'; lead.last_msg_at = new Date();
      await lead.save();
    } else if (lead && kind === 'chat' && result.ok) {
      const now = new Date();
      lead.last_message = preview(record); lead.last_direction = 'outbound';
      lead.unread = false; lead.last_msg_at = now;
      lead.awaiting_since = null;
      lead.msgs_out = (lead.msgs_out || 0) + 1;
      if (!lead.first_reply_at && lead.first_inbound_at) lead.first_reply_at = now;
      if ((lead.status || 'new') === 'new') lead.status = 'contacted';
      // A teammate answered: the AI hand-over / test draft is dealt with.
      if (lead.ai && (lead.ai.handoff_at || lead.ai.draft)) { lead.ai.handoff_at = null; lead.ai.draft = ''; }
      await lead.save();
    }
    events.emit('message', { lead: lead ? lead.toJSON() : null, message: saved.toJSON() });
  } catch (e) {
    console.error('WA log write failed:', e.message);
  }

  const label = msg.type === 'template' ? `template '${msg.name}'` : msg.type;
  if (result.ok) console.log(`✅ WA ${label} via ${provider.name} → +${to} | id=${result.id || '?'} | ${result.status}`);
  else console.error(`❌ WA ${label} via ${provider.name} → +${to} | ${result.error?.code} ${result.error?.detail}`);
  return { ...result, provider: provider.name, message: saved };
}

// A failed message that was just tried again: drop the old "Not delivered" one.
async function dropFailed(leadId, messageId) {
  if (!/^[a-f0-9]{24}$/i.test(String(messageId || ''))) return;
  await WhatsAppMessage.deleteOne({ _id: String(messageId), lead_id: leadId, direction: 'outbound', status: 'failed' });
}

module.exports = { dropFailed, events, preview, lineFor, recordInbound, recordEcho, applyStatus, deliver };
