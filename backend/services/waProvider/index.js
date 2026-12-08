// ╔══════════════════════════════════════════════════════╗
// ║  WhatsApp provider switch                               ║
// ║  WA_PROVIDER=interakt|meta  → inbox chats + broadcasts  ║
// ║  WA_NOTIFY_PROVIDER         → booking notifications     ║
// ║  Cutover (Mar 2027) = migrate number + set both to meta ║
// ╚══════════════════════════════════════════════════════╝
const adapters = {
  interakt: require('./interakt'),
  meta: require('./meta'),
};

function get(name) {
  return adapters[name] || null;
}

function active() {
  const want = (process.env.WA_PROVIDER || '').toLowerCase();
  if (adapters[want]) return adapters[want];
  return adapters.interakt.isConfigured() ? adapters.interakt : adapters.meta;
}

// Notifications historically went straight to Meta with WHATSAPP_TOKEN and
// their templates live on that WABA — keep that unless explicitly flipped.
function notifier() {
  const want = (process.env.WA_NOTIFY_PROVIDER || '').toLowerCase();
  if (adapters[want]) return adapters[want];
  return adapters.meta.isConfigured() ? adapters.meta : active();
}

// Reply from the number the guest wrote to, as long as that provider is
// still wired up; otherwise fall back to the active one.
function forLead(lead) {
  const ch = lead && adapters[lead.channel];
  return ch && ch.isConfigured() ? ch : active();
}

async function status() {
  const [interakt, meta] = await Promise.all([adapters.interakt.status(), adapters.meta.status()]);
  return {
    active: active().name,
    notifications: notifier().name,
    env: {
      WA_PROVIDER: process.env.WA_PROVIDER || '(unset)',
      WA_NOTIFY_PROVIDER: process.env.WA_NOTIFY_PROVIDER || '(unset)',
      WHATSAPP_VERIFY_TOKEN: !!process.env.WHATSAPP_VERIFY_TOKEN,
      META_APP_SECRET: !!process.env.META_APP_SECRET,
      INTERAKT_WEBHOOK_TOKEN: !!process.env.INTERAKT_WEBHOOK_TOKEN,
    },
    providers: { interakt, meta },
  };
}

module.exports = { get, active, notifier, forLead, status, adapters };
