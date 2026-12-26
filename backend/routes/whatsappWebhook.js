// ╔══════════════════════════════════════════════════════╗
// ║  Meta WhatsApp Cloud API webhook                       ║
// ║  Inbound messages + sent/delivered/read/failed ticks,  ║
// ║  normalized into the same inbox as Interakt.           ║
// ║  Meta App → WhatsApp → Configuration → Webhook:         ║
// ║    https://api.staydekho.com/api/whatsapp/webhook       ║
// ║    subscribe: messages                                  ║
// ╚══════════════════════════════════════════════════════╝
const router = require('express').Router();
const crypto = require('crypto');
const inbox = require('../services/waInbox');

router.get('/', (req, res) => {
  const mode      = req.query['hub.mode'];
  const token     = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('✅ WhatsApp webhook verified by Meta');
    return res.status(200).send(challenge);
  }
  console.warn('❌ WhatsApp webhook verification failed — token mismatch');
  return res.sendStatus(403);
});

// Only enforced once META_APP_SECRET is set, so turning this on can't
// silently break a webhook that's already working.
function signatureOk(req) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return true;
  const sig = req.get('x-hub-signature-256') || '';
  if (!req.rawBody || !sig.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'];

function normalizeMessage(m, value) {
  const contact = (value.contacts || []).find(c => c.wa_id === m.from) || value.contacts?.[0];
  const n = {
    provider: 'meta',
    business_phone_id: value.metadata?.phone_number_id || '',
    from: m.from,
    name: contact?.profile?.name || '',
    wa_message_id: m.id,
    timestamp: m.timestamp ? Number(m.timestamp) * 1000 : Date.now(),
    reply_to: m.context?.id || '',
    type: m.type,
    text: '',
    referral: m.referral,   // set when the guest came from a click-to-WhatsApp ad
  };
  if (m.type === 'text') n.text = m.text?.body || '';
  else if (MEDIA_TYPES.includes(m.type)) {
    const md = m[m.type] || {};
    n.media_type = m.type;
    n.media_id = md.id || '';
    n.media_mime = md.mime_type || '';
    n.media_filename = md.filename || '';
    n.text = md.caption || '';
  } else if (m.type === 'location') {
    const l = m.location || {};
    n.location = { lat: l.latitude, lng: l.longitude, name: l.name || '', address: l.address || '' };
    n.text = [l.name, l.address].filter(Boolean).join(', ');
  } else if (m.type === 'button') {
    n.text = m.button?.text || m.button?.payload || '';
  } else if (m.type === 'interactive') {
    const r = m.interactive?.button_reply || m.interactive?.list_reply || {};
    n.text = r.title || '';
    n.interactive_id = r.id || '';
  } else if (m.type === 'reaction') {
    n.text = m.reaction?.emoji ? `Reacted ${m.reaction.emoji}` : 'Removed reaction';
    n.reply_to = m.reaction?.message_id || n.reply_to;
  } else if (m.type === 'contacts') {
    n.text = (m.contacts || []).map(c => `${c.name?.formatted_name || ''} ${c.phones?.[0]?.phone || ''}`.trim()).join('\n');
  } else {
    n.type = 'unknown';
    // Meta never sends the content of these, at most what kind it was.
    const kind = { edit: 'an edited message', gif: 'a GIF', group_invite: 'a group invite', link_preview: 'a link', image: 'a photo', video: 'a video', poll: 'a poll', poll_creation: 'a poll', event: 'an event', product: 'a product' }[String(m.unsupported?.type || '').toLowerCase()];
    n.text = `Unsupported message${kind ? ': ' + kind : ''}`;
  }
  return n;
}

router.post('/', async (req, res) => {
  if (!signatureOk(req)) {
    console.warn('❌ Meta webhook signature mismatch — dropped');
    return res.sendStatus(401);
  }
  // Ack first: Meta retries (and eventually disables the webhook) on slow responses.
  res.sendStatus(200);
  try {
    for (const entry of req.body?.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        for (const m of value.messages || []) {
          await inbox.recordInbound(normalizeMessage(m, value)).catch(e => console.error('WA inbound save error:', e.message));
        }
        for (const s of value.statuses || []) {
          const err = s.errors?.[0];
          const updated = await inbox.applyStatus({
            wa_message_id: s.id, status: s.status,
            timestamp: s.timestamp ? Number(s.timestamp) * 1000 : Date.now(),
            error: err ? { code: String(err.code || ''), title: err.title || '', detail: err.error_data?.details || err.message || '' } : undefined,
          }).catch(e => console.error('WA status save error:', e.message));
          if (!updated) console.log(`📬 WA status: ${s.status} | +${s.recipient_id} | msg=${s.id}${err ? ` | ${err.code} ${err.title}` : ''}`);
        }
      }
    }
  } catch (e) {
    console.error('WhatsApp webhook processing error:', e.message);
  }
});

module.exports = router;
module.exports.normalizeMessage = normalizeMessage;
