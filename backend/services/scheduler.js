// ╔══════════════════════════════════════════════════════╗
// ║  Daily WhatsApp Reminder Scheduler                    ║
// ║  10:00 AM IST (04:30 UTC) every day                  ║
// ║  • Check-in reminder → guests checking in tomorrow   ║
// ║  • Caretaker alert   → caretaker for tomorrow's stay ║
// ║  • Balance reminder  → balance_amount > 0            ║
// ║  • Review request    → guests who checked out today  ║
// ╚══════════════════════════════════════════════════════╝
const cron = require('node-cron');
const { Booking } = require('../db/models');
const {
  notifyGuestCheckinReminder,
  notifyCaretakerCheckinReminder,
  notifyGuestBalanceDue,
  notifyGuestReviewRequest,
  notifyGuestStayCheckin,
} = require('./whatsapp');

function istDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD
}

async function runDailyReminders() {
  try {
    const tomorrow  = istDate(+1);
    const yesterday = istDate(-1);
    console.log(`⏰ Daily WA reminders: checkin_tomorrow=${tomorrow}, checkout_yesterday=${yesterday}`);

    // ── Check-in reminders ────────────────────────────────
    const arriving = await Booking.find({
      checkin:     tomorrow,
      status:      'confirmed',
      guest_phone: { $exists: true, $ne: '' },
    }).populate('property_id', 'name caretaker_name caretaker_phone manager_name manager_phone map_url travel_guide_url').lean();

    const autos = require('./waAutomations');
    const on = {};
    for (const k of ['checkin_reminder', 'balance_reminder', 'caretaker_alert', 'review_request']) on[k] = await autos.builtinOn(k).catch(() => true);
    for (const b of arriving) {
      const prop = b.property_id || {};
      if (on.checkin_reminder) await notifyGuestCheckinReminder(b, prop).catch(() => {});
      if (on.balance_reminder && b.balance_amount > 0) {
        await notifyGuestBalanceDue(b, prop.name || 'StayDekho Property').catch(() => {});
      }
      if (!on.caretaker_alert) continue;
      // Caretaker gets the same-day guest details
      await notifyCaretakerCheckinReminder(b, prop).catch(() => {});
      // Manager also gets caretaker-style reminder (reuse same function, same template)
      if (prop.manager_phone) {
        await notifyCaretakerCheckinReminder(b, {
          ...prop,
          caretaker_name:  prop.manager_name  || prop.caretaker_name,
          caretaker_phone: prop.manager_phone,
        }).catch(() => {});
      }
    }

    // ── Review requests ───────────────────────────────────
    const departed = await Booking.find({
      checkout:    yesterday,
      status:      { $in: ['checked_out', 'confirmed'] },
      guest_phone: { $exists: true, $ne: '' },
    }).populate('property_id', 'name').lean();

    for (const b of on.review_request ? departed : []) {
      const propName = b.property_id?.name || 'StayDekho Property';
      await notifyGuestReviewRequest(b, propName).catch(() => {});
    }

    console.log(`✅ WA reminders done — ${arriving.length} check-in, ${departed.length} review`);
  } catch (err) {
    console.error('❌ Daily WA scheduler error:', err.message);
  }
}

async function runEveningWelfare() {
  try {
    const today = istDate(0);
    console.log(`🌅 Evening welfare check: checkin_today=${today}`);

    if (!(await require('./waAutomations').builtinOn('evening_welfare').catch(() => true))) return console.log('🌅 Evening welfare is switched off');
    const checkedInToday = await Booking.find({
      checkin:     today,
      status:      { $in: ['confirmed', 'checked_in'] },
      guest_phone: { $exists: true, $ne: '' },
    }).populate('property_id', 'name caretaker_phone').lean();

    for (const b of checkedInToday) {
      const propName     = b.property_id?.name || 'StayDekho Property';
      const contactPhone = b.property_id?.caretaker_phone || process.env.BUSINESS_PHONE || '';
      await notifyGuestStayCheckin(b, propName, contactPhone).catch(() => {});
    }

    console.log(`✅ Evening welfare done — ${checkedInToday.length} guests`);
  } catch (err) {
    console.error('❌ Evening welfare scheduler error:', err.message);
  }
}

// Every 10 min: push a reminder for WhatsApp leads whose follow-up is due.
async function runWaFollowUps() {
  try {
    const { WhatsAppLead } = require('../db/models');
    const { notifyFollowUp } = require('./waPush');
    const due = await WhatsAppLead.find({ follow_up_at: { $ne: null, $lte: new Date() }, follow_up_notified: { $ne: true } }).limit(50);
    for (const lead of due) {
      await notifyFollowUp(lead).catch(e => console.error('Follow-up push error:', e.message));
      lead.follow_up_notified = true;
      await lead.save();
    }
  } catch (e) {
    console.error('WA follow-up job error:', e.message);
  }
}

async function runWaAutoReply() {
  try { await require('./waAutoReply').run(); }
  catch (e) { console.error('WA auto-reply job error:', e.message); }
}

function startScheduler() {
  cron.schedule('*/10 * * * *', runWaFollowUps);
  cron.schedule('* * * * *', runWaAutoReply);
  cron.schedule('* * * * *', () => require('./waAutoAssign').run().then(() => require('./waAutoAssign').moveLate()).catch(e => console.error('❌ WA auto-assign error:', e.message)));
  require('./waBroadcast').startWorker();
  cron.schedule('* * * * *', () => require('./morningReport').tick().catch(e => console.error('❌ Morning report:', e.message)));
  cron.schedule('* * * * *', () => require('./waAutoQuote').run().catch(e => console.error('❌ Quote prepare:', e.message)));
  cron.schedule('*/5 * * * *', () => require('./quoteFollow').run().catch(e => console.error('❌ Quote follow-up:', e.message)));
  // Advances paid on a quote page whose browser never came back to us.
  cron.schedule('*/2 * * * *', () => require('./quotePay').sweep(3).catch(e => console.error('❌ Quote payment sweep:', e.message)));
  cron.schedule('17 * * * *', () => require('./quotePay').sweep(48).catch(e => console.error('❌ Quote payment sweep:', e.message)));
  cron.schedule('* * * * *', () => require('./waAI').autoTick().catch(e => console.error('❌ WA AI auto-reply error:', e.message)));
  // Journeys: every 15 min, quiet hours are checked inside.
  cron.schedule('*/15 * * * *', () => require('./waAutomations').run().catch(e => console.error('❌ WA automations error:', e.message)));
  // 04:30 UTC = 10:00 AM IST — morning reminders + caretaker alerts
  cron.schedule('30 4 * * *', runDailyReminders, { timezone: 'UTC' });
  // 12:30 UTC = 6:00 PM IST — evening welfare check
  cron.schedule('30 12 * * *', runEveningWelfare, { timezone: 'UTC' });
  console.log('⏰ WhatsApp schedulers started — 10:00 AM & 6:00 PM IST daily');
}

module.exports = { startScheduler, runDailyReminders, runEveningWelfare, runWaFollowUps, runWaAutoReply };
