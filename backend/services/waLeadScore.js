// ╔══════════════════════════════════════════════════════╗
// ║  Lead scoring — rule-based, explainable                 ║
// ║  extract(): reads one inbound message for buying        ║
// ║  signals (dates, group size, price, intent, objection). ║
// ║  score(): 0–100 + hot/warm/cold + human-readable        ║
// ║  reasons, recomputed on every read so it decays.        ║
// ╚══════════════════════════════════════════════════════╝
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*';

// Guests write in English + Hinglish, so each signal checks both.
const RE = {
  price: /\b(price|prices|pricing|rate|rates|cost|tariff|charges?|budget|kitna|kitne|kya rate|per night|package|quote|₹|rs\.?\s?\d)/i,
  intent: /\b(book|booking|confirm|advance|pay|payment|upi|reserve|available|availability|khali|vacant|lock|finali[sz]e|kab tak confirm|token)\b/i,
  objection: /\b(not interested|no thanks|cancel|mehenga|mehnga|too (costly|expensive|much)|expensive|costly|discount nahi|booked (another|elsewhere)|nahi chahiye|plan cancel|later dekhte)\b/i,
  dateWords: /\b(today|tomorrow|kal|parso|weekend|this (friday|saturday|sunday)|next (week|month|weekend)|new year|nye|diwali|holi|christmas)\b/i,
};

function parseTripDate(text, now = new Date()) {
  const t = text.toLowerCase();
  let m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|to|–)\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\s*(?:of\\s+)?${MONTH_RE}`));
  let day, mon;
  if (m) { day = +m[1]; mon = MONTHS[m[2].slice(0, 4) === 'sept' ? 'sept' : m[2].slice(0, 3)]; }
  else {
    m = t.match(new RegExp(`${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
    if (m) { mon = MONTHS[m[1].slice(0, 3)]; day = +m[2]; }
    else {
      m = t.match(/\b(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?\b/);
      if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) { day = +m[1]; mon = +m[2] - 1; }
    }
  }
  if (day === undefined || mon === undefined || day < 1 || day > 31) {
    if (/\b(tomorrow|kal)\b/i.test(t)) return { date: new Date(now.getTime() + 864e5), text: 'tomorrow' };
    if (/\btoday\b/i.test(t)) return { date: now, text: 'today' };
    return null;
  }
  let year = now.getFullYear();
  let d = new Date(Date.UTC(year, mon, day, 6, 30));
  // "5 Jan" said in December means next year.
  if (d.getTime() < now.getTime() - 2 * 864e5) d = new Date(Date.UTC(year + 1, mon, day, 6, 30));
  return { date: d, text: m[0].trim() };
}

function extract(text, now = new Date()) {
  const t = String(text || '');
  if (!t.trim()) return {};
  const out = {};
  if (RE.price.test(t)) out.price = true;
  if (RE.intent.test(t)) out.intent = true;
  if (RE.objection.test(t)) out.objection = true;
  const trip = parseTripDate(t, now);
  if (trip) { out.dates = true; out.travel_date = trip.date; out.trip_text = trip.text; }
  else if (RE.dateWords.test(t)) out.dates = true;
  const g = t.match(/\b(\d{1,3})\s*(?:\+\s*)?(people|persons?|pax|guests?|members?|log|logon|adults?|friends|bande|ppl|couples?)\b/i);
  if (g) {
    const n = +g[1] * (/couple/i.test(g[2]) ? 2 : 1);
    if (n > 0 && n < 500) out.guests = n;
  }
  const b = t.match(/\b(?:budget|upto|up to|within|under|around)\s*(?:rs\.?|₹|inr)?\s*(\d+(?:[.,]\d+)?)\s*(k|thousand|hazar|l|lakh|lac)?\b/i);
  if (b) {
    let v = parseFloat(b[1].replace(',', ''));
    const u = (b[2] || '').toLowerCase();
    if (u === 'k' || u === 'thousand' || u === 'hazar') v *= 1000;
    if (u === 'l' || u === 'lakh' || u === 'lac') v *= 100000;
    if (v >= 500) out.budget = Math.round(v);
  }
  return out;
}

// Merge a message's signals into the lead without overwriting values the
// admin typed in by hand (those fields are only filled if empty).
function applySignals(lead, sig) {
  lead.signals = lead.signals || {};
  for (const k of ['dates', 'price', 'intent', 'objection']) if (sig[k]) lead.signals[k] = true;
  if (sig.travel_date && !lead.travel_date) { lead.travel_date = sig.travel_date; lead.trip_text = sig.trip_text || ''; }
  if (sig.guests && !lead.guests) lead.guests = sig.guests;
  if (sig.budget && !lead.budget) lead.budget = sig.budget;
}

const STATUS_BASE = { new: 20, contacted: 28, quoted: 45, converted: 100, lost: 0 };
const H = 3600e3;

function score(lead, now = Date.now()) {
  const st = lead.status || 'new';
  if (st === 'converted') return { score: 100, temp: 'won', reasons: ['✅ Converted'] };
  if (st === 'lost') return { score: 0, temp: 'lost', reasons: [lead.lost_reason ? `❌ ${lead.lost_reason}` : '❌ Lost'] };

  const s = lead.signals || {};
  let v = STATUS_BASE[st] ?? 20;
  const reasons = [];
  if (s.intent) { v += 18; reasons.push('✅ Wants to book'); }
  if (s.dates || lead.travel_date) { v += 14; reasons.push(lead.trip_text ? `📅 ${lead.trip_text}` : '📅 Dates shared'); }
  if (lead.guests) { v += 8; reasons.push(`👥 ${lead.guests} guests`); }
  if (s.price) { v += 8; reasons.push('💰 Asked price'); }
  if (lead.budget) { v += 4; reasons.push(`🎯 Budget ₹${Number(lead.budget).toLocaleString('en-IN')}`); }
  if ((lead.msgs_in || 0) >= 4) { v += 6; reasons.push('💬 Engaged chat'); }

  if (lead.travel_date) {
    const days = Math.round((new Date(lead.travel_date).getTime() - now) / 864e5);
    if (days < -1) { v -= 25; reasons.push('⌛ Trip date passed'); }
    else if (days <= 14) { v += 12; reasons.push(days <= 0 ? '⏰ Trip today/tomorrow' : `⏰ Trip in ${days}d`); }
    else if (days <= 45) { v += 5; }
  }

  const lastIn = lead.last_inbound_at ? now - new Date(lead.last_inbound_at).getTime() : null;
  if (lastIn !== null) {
    if (lastIn < 24 * H) { v += 10; reasons.push('🟢 Active today'); }
    else if (lastIn > 7 * 24 * H) { v -= 25; reasons.push(`💤 Silent ${Math.floor(lastIn / (24 * H))}d`); }
    else if (lastIn > 3 * 24 * H) { v -= 12; reasons.push(`💤 Silent ${Math.floor(lastIn / (24 * H))}d`); }
  }
  if (s.objection) { v -= 20; reasons.push('👎 Objection raised'); }

  v = Math.max(1, Math.min(99, Math.round(v)));
  return { score: v, temp: v >= 60 ? 'hot' : v >= 35 ? 'warm' : 'cold', reasons };
}

module.exports = { extract, applySignals, score, parseTripDate };
