// ╔══════════════════════════════════════════════════════╗
// ║  WhatsApp Notifications (via services/waProvider)     ║
// ║  Booking bante hi owner + caretaker + admin ko update ║
// ║  Provider = WA_NOTIFY_PROVIDER, else Meta if its keys ║
// ║  exist. Every send is logged in WhatsAppMessage.      ║
// ╚══════════════════════════════════════════════════════╝
const wa = require('./waProvider');
const inbox = require('./waInbox');
const { docKey } = require('../utils/security');

// Free-form text only reaches someone who messaged us in the last 24h —
// used for staff/admin alerts, everything guest-facing is a template.
async function sendWhatsApp(phone, message) {
  const p = wa.notifier();
  if (!p.isConfigured()) {
    console.log(`📱 [WhatsApp DRY-RUN — ${p.name} not configured] To ${phone}:
${message}
`);
    return { success: false, reason: 'not configured' };
  }
  const r = await inbox.deliver({ to: phone, provider: p, kind: 'notification', sender: 'system' }, { type: 'text', text: message });
  return r.ok ? { success: true, messageId: r.id } : { success: false, reason: r.error?.detail || 'failed' };
}

// ── Booking notification: owner + caretaker + manager ──
async function notifyTeamNewBooking(booking, property) {
  const fmtD = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };
  const INR  = n => Number(n || 0).toLocaleString('en-IN');

  // Owner — template (payout breakdown)
  if (property?.owner_phone) {
    const total      = require('./addons').stayOf(booking);
    const remitted   = Number(booking.remitted_tax || 0);
    const net        = total - remitted;
    const ownerShare = Math.round(net * 0.7);
    sendWhatsAppTemplate(property.owner_phone, 'staydekho_owner_new_booking', [
      property.owner_name || 'ji',
      property.name || 'Property',
      booking.guest_name || '—',
      fmtD(booking.checkin),
      fmtD(booking.checkout),
      String(booking.nights || 1),
      String(booking.guests || 1),
      INR(net),
      INR(ownerShare),
      // /payout/:id is served by THIS backend (routes/invoice.js), not the
      // static frontend — FRONTEND_URL was pointing guests at staydekho.com
      // which has no such route and 404s.
      `${process.env.API_URL || 'https://api.staydekho.com'}/payout/${booking._id}?k=${docKey('payout', booking._id)}`,
    ]).catch(() => {});
  }

  // Caretaker — template (Hinglish)
  if (property?.caretaker_phone) {
    sendWhatsAppTemplate(property.caretaker_phone, 'staydekho_caretaker_new_booking', [
      property.caretaker_name || 'ji',
      property.name || 'Property',
      booking.guest_name || '—',
      booking.guest_phone || '—',
      fmtD(booking.checkin),
      fmtD(booking.checkout),
      String(booking.guests || 1),
    ]).catch(() => {});
  }

  // Manager — same as caretaker template
  if (property?.manager_phone) {
    sendWhatsAppTemplate(property.manager_phone, 'staydekho_caretaker_new_booking', [
      property.manager_name || 'ji',
      property.name || 'Property',
      booking.guest_name || '—',
      booking.guest_phone || '—',
      fmtD(booking.checkin),
      fmtD(booking.checkout),
      String(booking.guests || 1),
    ]).catch(() => {});
  }
}

// ── Cancellation notification ───────────────────────────
async function notifyTeamBookingCancelled(booking, property) {
  const fmtD = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };
  const params = [
    property?.owner_name || 'ji',
    property?.name || 'Property',
    booking.guest_name || '—',
    fmtD(booking.checkin),
    fmtD(booking.checkout),
  ];
  const careParams = [
    property?.caretaker_name || 'ji',
    property?.name || 'Property',
    booking.guest_name || '—',
    fmtD(booking.checkin),
    fmtD(booking.checkout),
  ];

  if (property?.owner_phone)     sendWhatsAppTemplate(property.owner_phone, 'staydekho_owner_cancelled', params).catch(() => {});
  if (property?.caretaker_phone) sendWhatsAppTemplate(property.caretaker_phone, 'staydekho_caretaker_cancelled', careParams).catch(() => {});
  if (property?.manager_phone)   sendWhatsAppTemplate(property.manager_phone, 'staydekho_caretaker_cancelled', [
    property.manager_name || 'ji', ...careParams.slice(1)
  ]).catch(() => {});
}

// ── Guest: booking cancelled ─────────────────────────────
// Needs the template staydekho_guest_cancelled (Utility, English) approved on
// the notification number; until then the send fails and only shows in the log.
//   Hello {{1}}, your booking at *{{2}}* is cancelled.
//   📅 Check-in: {{3}} / 📅 Check-out: {{4}} / 🔖 Booking ID: {{5}}
//   If you did not ask for this, or have a question, please message us on {{6}}.
//   — StayDekho
// OTA guests are told by the platform, where they cancelled and paid.
async function notifyGuestCancelledWA(booking, propertyName) {
  if (!booking.guest_phone || !['direct', 'walkin'].includes(booking.platform || 'direct')) return;
  const fmtD = s => new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_guest_cancelled', [
    booking.guest_name || 'Guest', propertyName || 'StayDekho', fmtD(booking.checkin), fmtD(booking.checkout),
    `SD-${String(booking.booking_no || 0).padStart(4, '0')}`, process.env.BUSINESS_PHONE || '+91 87699 05983',
  ]);
}

// ── Template message sender (for guest outbound messages) ─
// Meta requires pre-approved templates for business-initiated messages.
//
// Templates to create in Meta Business Manager → WhatsApp → Message Templates:
//
// 1. Name: staydekho_booking_confirmed  Category: UTILITY  Language: English
//    Body: "Hello {{1}}, your booking at *{{2}}* is confirmed! 🏠\n\n📅 Check-in: {{3}}\n📅 Check-out: {{4}}\n🌙 {{5}} nights | {{6}} guests\n🔖 Booking ID: {{7}}\n\nFor help: {{8}}\nThank you for choosing StayDekho!"
//
// 2. Name: staydekho_checkin_reminder  Category: UTILITY  Language: English
//    Body: "Hello {{1}}, your stay at *{{2}}* begins tomorrow! 🏡\n\n📅 Check-in: {{3}} after 2:00 PM\n📞 Contact us: {{4}}\n\nSee you soon! — StayDekho"
//
// 3. Name: staydekho_balance_reminder  Category: UTILITY  Language: English
//    Body: "Hello {{1}}, reminder for your upcoming stay at *{{2}}*.\n\n💰 Balance due at check-in: ₹{{3}}\nPlease have the amount ready.\n\n— StayDekho"
//
// 4. Name: staydekho_review_request  Category: MARKETING  Language: English
//    Body: "Hello {{1}}, we hope you enjoyed your stay at *{{2}}*! 🌟\n\nYour feedback means a lot to us and helps future guests.\n\nThank you for choosing StayDekho! 🙏"
//
// After approval, set env var: WHATSAPP_LANG=en (or en_US / en_GB)
// ─────────────────────────────────────────────────────────────

async function sendWhatsAppTemplate(phone, templateName, params = []) {
  const p = wa.notifier();
  if (!p.isConfigured()) {
    console.log(`📱 [WA TEMPLATE DRY-RUN — ${p.name} not configured] ${phone} | ${templateName} | params: ${params.join(', ')}`);
    return { success: false, reason: 'not configured' };
  }
  const r = await inbox.deliver({ to: phone, provider: p, kind: 'notification', sender: 'system' },
    { type: 'template', name: templateName, language: process.env.WHATSAPP_LANG || 'en', body: params });
  return r.ok ? { success: true, messageId: r.id } : { success: false, reason: r.error?.detail || 'failed' };
}

// ── Guest: booking confirmed ───────────────────────────────
// property can be a Property object or just a name string (backwards compat)
//
// Direct/walk-in bookings show "Advance Paid / Balance at Check-in" because
// StayDekho collected that payment directly. OTA bookings (Airbnb, Booking.com,
// etc.) are paid to the platform, not to us — showing our own advance/balance
// language there is just wrong, and the ₹ symbol is baked into the approved
// template text (not the dynamic value), so we can't swap in "Paid via
// Airbnb" without the currency symbol landing in front of it.
// staydekho_booking_confirmed_ota is a SEPARATE template for this reason —
// it must be created and approved in Meta Business Manager before this path
// will actually send (Category: UTILITY). No invoice link here on purpose —
// Airbnb/the OTA already gives the guest their own payment receipt; our
// invoice shows Total/Advance/Balance in StayDekho's own terms, which would
// just contradict what the guest sees on Airbnb. Suggested body:
//   "Hello {{1}}! 🎉\nYour getaway is officially booked — and we can't wait
//   to host you!\n\n🏠 {{2}}\n📅 Check-in: {{3}}\n📅 Check-out: {{4}}\n🌙
//   {{5}} Nights | {{6}} Guests\n🎫 Booking ID: {{7}}\n\n✅ Booked & paid via
//   {{8}} — no further payment needed to StayDekho.\n\n📞 Your Caretaker:
//   {{9}} — {{10}}\n📍 Location: {{11}}\n\nQuestions? We're always here:
//   {{12}}\n\nGet ready for a beautiful stay! 🏖️\n— StayDekho"
async function notifyGuestBookingConfirmed(booking, property) {
  if (!booking.guest_phone) return;
  const fmtD = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };
  const INR  = n => Number(n || 0).toLocaleString('en-IN');
  const prop        = typeof property === 'string' ? { name: property } : (property || {});
  const propName    = prop.name || 'StayDekho Property';
  const bookingCode = `SD-${String(booking.booking_no || 0).padStart(4, '0')}`;
  const contact     = process.env.BUSINESS_PHONE || '+91 87699 05983';
  // /invoice/:id is served by THIS backend (routes/invoice.js), not the
  // static frontend — FRONTEND_URL was pointing guests at staydekho.com
  // which has no such route and 404s.
  // ?k= is the signed key the public invoice page requires (utils/security.js)
  const invoiceUrl  = `${process.env.API_URL || 'https://api.staydekho.com'}/invoice/${booking._id}?k=${docKey('invoice', booking._id)}`;

  const platform = booking.platform || 'direct';
  const isDirect = platform === 'direct' || platform === 'walkin';
  const PLATFORM_LABELS = { airbnb: 'Airbnb', booking_com: 'Booking.com', agoda: 'Agoda', mmt_goibibo: 'MMT / Goibibo' };

  if (isDirect) {
    sendWhatsAppTemplate(booking.guest_phone, 'staydekho_booking_confirmed', [
      booking.guest_name || 'Guest',          // {{1}}
      propName,                                // {{2}}
      fmtD(booking.checkin),                   // {{3}}
      fmtD(booking.checkout),                  // {{4}}
      String(booking.nights || 1),             // {{5}}
      String(booking.guests || 1),             // {{6}}
      bookingCode,                             // {{7}}
      INR(booking.amount || 0),                // {{8}} advance paid
      INR(booking.balance_amount || 0),        // {{9}} balance
      invoiceUrl,                              // {{10}} invoice link
      prop.caretaker_name || 'StayDekho Team', // {{11}}
      prop.caretaker_phone || contact,         // {{12}}
      prop.map_url || '',                      // {{13}} maps link
      contact,                                 // {{14}}
    ]).catch(() => {});
  } else {
    sendWhatsAppTemplate(booking.guest_phone, 'staydekho_booking_confirmed_ota', [
      booking.guest_name || 'Guest',                  // {{1}}
      propName,                                        // {{2}}
      fmtD(booking.checkin),                            // {{3}}
      fmtD(booking.checkout),                           // {{4}}
      String(booking.nights || 1),                      // {{5}}
      String(booking.guests || 1),                      // {{6}}
      bookingCode,                                      // {{7}}
      PLATFORM_LABELS[platform] || platform,            // {{8}} "Airbnb" etc.
      prop.caretaker_name || 'StayDekho Team',          // {{9}}
      prop.caretaker_phone || contact,                  // {{10}}
      prop.map_url || '',                                // {{11}} maps link
      contact,                                            // {{12}}
    ]).catch(() => {});
  }
}

// ── Guest: check-in reminder (called by scheduler) ────────
async function notifyGuestCheckinReminder(booking, property) {
  if (!booking.guest_phone) return;
  const fmtD    = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };
  const prop    = typeof property === 'string' ? { name: property } : (property || {});
  const INR     = n => Number(n || 0).toLocaleString('en-IN');
  const contact = process.env.BUSINESS_PHONE || '+91 87699 05983';
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_checkin_reminder', [
    booking.guest_name || 'Guest',                          // {{1}}
    prop.name || 'StayDekho Property',                      // {{2}}
    fmtD(booking.checkin),                                  // {{3}}
    fmtD(booking.checkout),                                 // {{4}}
    prop.caretaker_name || 'StayDekho Team',                // {{5}}
    prop.caretaker_phone || contact,                        // {{6}}
    INR(booking.balance_amount || 0),                       // {{7}}
    prop.travel_guide_url || contact,                       // {{8}}
  ]);
}

// ── Caretaker: check-in reminder (called by scheduler) ────
async function notifyCaretakerCheckinReminder(booking, property) {
  if (!property?.caretaker_phone) return;
  const fmtD = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };
  return sendWhatsAppTemplate(property.caretaker_phone, 'staydekho_caretaker_checkin_reminder', [
    property.caretaker_name || 'ji',   // {{1}}
    property.name || 'Property',        // {{2}}
    booking.guest_name || '—',          // {{3}}
    booking.guest_phone || '—',         // {{4}}
    fmtD(booking.checkin),              // {{5}}
    fmtD(booking.checkout),             // {{6}}
    String(booking.guests || 1),        // {{7}}
  ]);
}

// ── Guest: balance due reminder ────────────────────────────
async function notifyGuestBalanceDue(booking, propertyName) {
  if (!booking.guest_phone || !(booking.balance_amount > 0)) return;
  const INR = n => Number(n || 0).toLocaleString('en-IN');
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_balance_reminder', [
    booking.guest_name || 'Guest',
    propertyName,
    INR(booking.balance_amount),
  ]);
}

// ── Guest: balance payment received (1 hr delay) ──────────
async function notifyGuestPaymentReceived(booking, propertyName) {
  if (!booking.guest_phone) return;
  const INR = n => Number(n || 0).toLocaleString('en-IN');
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_payment_received', [
    booking.guest_name || 'Guest',
    INR(booking.balance_amount),
    propertyName,
    process.env.BUSINESS_PHONE || '+91 87699 05983',
  ]);
}

// ── Guest: evening check-in day welfare check ─────────────
async function notifyGuestStayCheckin(booking, propertyName, contactPhone) {
  if (!booking.guest_phone) return;
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_stay_checkin', [
    booking.guest_name || 'Guest',
    propertyName,
    contactPhone || process.env.BUSINESS_PHONE || '+91 87699 05983',
  ]);
}

// ── Guest: review request (called by scheduler) ───────────
async function notifyGuestReviewRequest(booking, propertyName) {
  if (!booking.guest_phone) return;
  return sendWhatsAppTemplate(booking.guest_phone, 'staydekho_review_request', [
    booking.guest_name || 'Guest',
    propertyName,
  ]);
}

module.exports = {
  sendWhatsApp,
  sendWhatsAppTemplate,
  notifyTeamNewBooking,
  notifyTeamBookingCancelled,
  notifyGuestCancelledWA,
  notifyGuestBookingConfirmed,
  notifyGuestCheckinReminder,
  notifyCaretakerCheckinReminder,
  notifyGuestBalanceDue,
  notifyGuestPaymentReceived,
  notifyGuestStayCheckin,
  notifyGuestReviewRequest,
};
