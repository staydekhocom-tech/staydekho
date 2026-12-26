// ── Booking details: the form a guest fills on WhatsApp, and reading it back
// into the Add Booking form. Rules only, nothing leaves the browser. Anything
// that could mean two things is left empty and pointed out, never guessed.
const sdBk = (() => {
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const isoOf = (y, m, d) => { const x = new Date(Date.UTC(y, m, d)); return x.getUTCMonth() === m && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null; };
  const plus = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const nightsOf = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const dmy = s => (s ? s.split('-').reverse().join('/') : '');

  // Order matters: "Remaining amount at check in" is money, "Check-in time" is not a date.
  const LABELS = [
    ['skip', 'a+dh?a+r|upi|id proof|payment screenshot|ss of|screenshot|photo'],
    ['net', '(?:platform )?net payout|you earn|payout'],
    ['tax', '(?:remitted|occupancy) tax'],
    ['balance', '(?:remaining|balance|pending|due)(?: (?:amount|payment|due|to be paid|at|the|time|of|on|check ?-? ?in|arrival))*'],
    ['advance', '(?:advance|token)(?: (?:amount|paid|payment|received|given))*'],
    ['guests', '(?:total )?(?:(?:no\\.?|number) of )?(?:guests?|people|persons?|pax|members?)'],
    ['adults', '(?:total )?(?:(?:no\\.?|number) of )?adults?'],
    ['kids', '(?:(?:no\\.?|number) of )?(?:kids?|child(?:ren)?)'],
    ['nights', '(?:total )?(?:(?:no\\.?|number) of )?nights?'],
    ['total', '(?:final|total|full|package|villa|booking)(?: booking)? (?:amount|price|cost|rent|payment)|total|amount'],
    ['gstin', 'gst(?:in)?(?: (?:number|num|no\\.?))?'],
    ['billName', '(?:company|firm|business|billing|bill) name|bill to'],
    ['billAddr', '(?:billing |company |office )?address'],
    ['name', '(?:full |guest |your )?name'],
    ['phone', '(?:mobile|phone|contact|whats ?app|mob\\.?|cell)(?: (?:number|num|no\\.?))?'],
    ['email', 'e ?-? ?mail(?: (?:id|address))?'],
    ['arrival', '(?:expected |arrival |check ?-? ?in )+time|arriving (?:at|by)'],
    ['skip', 'check ?-? ?out time'],
    ['both', 'check ?-? ?in (?:and|&|/|to|-) ?check ?-? ?out(?: dates?)?|(?:stay |travel |booking )?dates?'],
    ['checkin', 'check ?-? ?in(?: date)?|arrival(?: date)?|from date'],
    ['checkout', 'check ?-? ?out(?: date)?|departure(?: date)?|to date'],
    ['platform', 'platform|booked on|source'],
    ['villa', 'villa|property|homestay|stay at'],
    ['notes', 'special requests?|requests?|notes?|remarks?'],
  ].map(([k, re]) => [k, new RegExp(`^(?:${re.replace(/ \?/g, '\\s*').replace(/ /g, '\\s+')})(?![a-z])`, 'i')]);
  const TEXT = ['name', 'villa', 'notes', 'billName', 'billAddr', 'arrival'];   // need a ":" or "-", a plain sentence doesn't count
  const EMPTY = /^(?:n\/?a|nil|none|nahi|no|not? (?:any|needed|required)|x+|[-–—._]+)?$/i;

  function lines(text) {
    const out = {}, put = (k, v) => { if (k !== 'skip' && !out[k]) out[k] = v; };
    const rows = String(text || '').replace(/\r/g, '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').split('\n').map(l => l.replace(/[*_~`]/g, '').replace(/^[^\p{L}\p{N}]+/u, '').trim());
    const read = l => {
      for (const [k, re] of LABELS) {
        const m = l.match(re); if (!m) continue;
        const rest = l.slice(m[0].length).replace(/^\s*(?:\([^)]*\)\s*)*/, '');
        const sep = rest.match(/^\s*(?::\s*[-–—]?|[=–—-]+)\s*/);
        if (!sep && rest && TEXT.includes(k)) return null;
        return { k, v: rest.slice(sep ? sep[0].length : 0).trim() };
      }
      return null;
    };
    for (let i = 0; i < rows.length; i++) {
      const r = read(rows[i]); if (!r) continue;
      let v = r.v;
      const next = () => rows[i + 1] && !read(rows[i + 1]) && !/^(?:please|for |fill|thank|also|note)/i.test(rows[i + 1]);
      if (!v && next()) v = rows[++i];
      if (['billAddr', 'notes'].includes(r.k)) for (let n = 0; v && n < 3 && next(); n++) v += ', ' + rows[++i];
      if (!EMPTY.test(v) || (r.k === 'kids' && v)) put(r.k, v);
    }
    return out;
  }

  // → { d, m, y } with whatever the guest wrote (month 0-11), { iso } or null.
  function day(v, base) {
    let t = String(v || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?|noon|baje)\b/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' ')
      .replace(/\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b/g, ' ').replace(/(\d)\s*(?:st|nd|rd|th)\b/g, '$1 ').replace(/\s+/g, ' ').trim();
    if (/^(today|aaj)$/.test(t)) return { iso: base };
    if (/^(tomorrow|kal)$/.test(t)) return { iso: plus(base, 1) };
    const Y = y => (y ? (+y < 100 ? 2000 + +y : +y) : null);
    let m = t.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
    if (m) return { d: +m[3], m: m[2] - 1, y: +m[1] };
    m = t.match(/\b(\d{1,2})\s?[-/., ]\s?(\d{1,2})\s?[-/., ]\s?(20\d{2}|\d{2})\b/);
    if (m) return +m[2] > 12 && +m[1] <= 12 ? { d: +m[2], m: m[1] - 1, y: Y(m[3]), swapped: true } : { d: +m[1], m: m[2] - 1, y: Y(m[3]) };
    const W = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*', YR = "(?:[\\s,./'’-]*(20\\d{2}|\\d{2}))?(?!\\d)";
    m = t.match(new RegExp(`(?<!\\d)(\\d{1,2})[\\s,./-]*(?:of )?${W}${YR}`));
    if (m) return { d: +m[1], m: MON.indexOf(m[2]), y: Y(m[3]) };
    m = t.match(new RegExp(`\\b${W}[\\s,./-]*(\\d{1,2})(?!\\d)(?:[\\s,./'’-]+(20\\d{2}|\\d{2})(?!\\d))?`));
    if (m) return { d: +m[2], m: MON.indexOf(m[1]), y: Y(m[3]) };
    m = t.match(/^(\d{1,2})\s?[-/.]\s?(\d{1,2})$/);
    if (m) return +m[2] > 12 && +m[1] <= 12 ? { d: +m[2], m: m[1] - 1, swapped: true } : { d: +m[1], m: m[2] - 1 };
    m = t.match(/^\D*(\d{1,2})\D*$/);
    return m && +m[1] >= 1 && +m[1] <= 31 ? { d: +m[1] } : null;
  }
  const fits = (p, s) => +s.slice(8) === p.d && (p.m == null || +s.slice(5, 7) - 1 === p.m);
  // First date from `from` (step 1) or back from it (step -1) that fits the words.
  function resolve(p, from, step) {
    if (!p) return null;
    if (p.iso) return p.iso;
    if (p.y) return p.m == null ? null : isoOf(p.y, p.m, p.d);
    for (let i = 0, s = from; i < (p.m == null ? 62 : 366 * 4); i++, s = plus(s, step)) if (fits(p, s)) return s;
    return null;
  }
  function split(v) {
    const m = v.match(/^(.+?)\s*(?:\bto\b|\btill?\b|\buntil\b|\bse\b|–|—|→|\s-\s|&|\band\b)\s*(.+)$/i) || v.match(/^(\d{1,2}(?:st|nd|rd|th)?)\s*-\s*(\d{1,2}(?:st|nd|rd|th)?\s*[a-z]{3}.*)$/i);
    return m ? [m[1], m[2]] : null;
  }

  function money(v) {
    const t = String(v || '').replace(/(\d)[,\s](?=\d{2,3}(?!\d)|\d{2,3},)/g, '$1');
    const all = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(k\b|lakhs?\b|lacs?\b|l\b|%)?/gi)];
    if (all.length !== 1 || all[0][2] === '%') return all.length ? NaN : null;
    const u = (all[0][2] || '').toLowerCase();
    return Math.round(+all[0][1] * (u[0] === 'k' ? 1e3 : u[0] === 'l' ? 1e5 : 1));
  }
  const count = v => { const m = String(v || '').match(/^\D{0,12}?(\d{1,3})(?:\s*(?:-|–|to)\s*(\d{1,3}))?/); return m ? Math.max(+m[1], +(m[2] || 0)) : null; };

  const PLAIN = new Set('staydekho by the a an in at of villa homestay stay stays house home private entire full udaipur with near and'.split(' '));
  const words = s => String(s || '').toLowerCase().replace(/(\d)\s*bhk/g, '$1bhk').split(/[^a-z0-9]+/).filter(w => w && !PLAIN.has(w));
  function villa(v, props) {
    const key = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
    const same = props.filter(p => key(p.name) === key(v)); if (same.length === 1) return same;
    const w = words(v); if (!w.length) return [];
    return props.filter(p => { const n = words(p.name); return w.every(x => n.includes(x)); });
  }

  // today = the day the message was written; now = the real today.
  function read(text, { today, now = today, props = [] } = {}) {
    const L = lines(text), f = {}, check = [], flag = (k, why) => check.push({ k, why });
    if (L.name) f.name = L.name === L.name.toLowerCase() ? L.name.replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()) : L.name;
    const mail = (L.email || text || '').match(/[^\s@,;:<>()]+@[^\s@,;:<>()]+\.[a-z]{2,}/i);
    if (mail) f.email = mail[0].toLowerCase(); else if (L.email) flag('email', 'This email does not look right');
    if (L.phone) {
      const one = L.phone.split(/[/,&]|\bor\b/)[0], n = one.replace(/\D/g, '').replace(/^0+/, ''), ten = n.length === 12 && n.startsWith('91') ? n.slice(2) : n;
      if (/^[6-9]\d{9}$/.test(ten)) f.phone = ten; else { f.phone = one.trim(); flag('phone', 'Not a 10-digit Indian number'); }
    }

    let a = L.checkin, b = L.checkout;
    if (L.both && !a && !b) [a, b] = split(L.both) || [L.both, ''];
    else if (a && !b && split(a)) [a, b] = split(a);
    const pa = day(a, today), pb = day(b, today);
    if (a && !pa) flag('checkin', `Could not read the date "${a.slice(0, 30)}"`);
    if (b && !pb) flag('checkout', `Could not read the date "${b.slice(0, 30)}"`);
    let cin = resolve(pa, today, 1), cout = null;
    if (pb) {
      cout = resolve(pb, cin ? plus(cin, 1) : today, 1);
      // "27th" with "29 Dec 2026", or "30 Dec" with "2 Jan 2027": count back from the check-out.
      if (cout && pa && !pa.iso && !pa.y && (pb.y || (pa.m == null && pb.m != null))) {
        if (!pb.y && !pb.iso) cout = resolve(pb, plus(today, 1), 1);
        cin = resolve(pa, plus(cout, -1), -1) || cin;
      }
    }
    if (pa && !cin) flag('checkin', 'This date does not exist');
    if (pb && !cout) flag('checkout', 'This date does not exist');
    if (cin && !cout && !b) { const n = count(L.nights); if (n > 0 && n <= 60) cout = plus(cin, n); }
    if (cin && cout && cout <= cin) { flag('checkout', `Check-out ${dmy(cout)} is not after check-in ${dmy(cin)}`); cout = null; }
    if (pa?.swapped || pb?.swapped) flag('checkin', 'Date was written month first, check it');
    else if (cin && cout && ((pa && !pa.y && !pa.iso) || (pb && !pb.y && !pb.iso))) flag('checkin', `Full date was not written. Taken as ${dmy(cin)} to ${dmy(cout)}`);
    else if (cin && pa && !pa.y && !pa.iso) flag('checkin', `Full date was not written. Taken as ${dmy(cin)}`);
    if (cin && cin < now) flag('checkin', 'Check-in date is in the past');
    if (cin && cout && nightsOf(cin, cout) > 30) flag('checkout', `${nightsOf(cin, cout)} nights, check the dates`);
    if (cin && cout && L.nights && count(L.nights) && count(L.nights) !== nightsOf(cin, cout)) flag('checkout', `Message says ${count(L.nights)} nights, dates give ${nightsOf(cin, cout)}`);
    if (cin) f.checkin = cin;
    if (cout) f.checkout = cout;

    const ad = count(L.adults), kd = count(L.kids), g = count(L.guests);
    if (ad) { f.adults = ad; f.kids = kd || 0; f.guests = Math.max(ad + (kd || 0), g || 0); } else if (g) f.guests = g;

    for (const k of ['total', 'advance', 'balance', 'net', 'tax']) {
      const n = L[k] ? money(L[k]) : null;
      if (Number.isNaN(n)) flag(k === 'balance' ? 'total' : k, `Could not read the ${k} amount "${L[k].slice(0, 30)}"`); else if (n != null) f[k] = n;
    }
    const { total: t, advance: v, balance: r } = f;
    if (t == null && v != null && r != null) { f.total = v + r; f.summed = true; }
    else if (t != null && v == null && r != null && t >= r) f.advance = t - r;
    else if (t != null && v != null && r != null && v + r !== t) flag('total', `Advance ${v} + balance ${r} = ${v + r}, but the total says ${t}`);
    if (f.total != null && f.advance > f.total) flag('advance', 'Advance is more than the total');

    if (L.villa) { const hit = villa(L.villa, props); f.villa = L.villa; if (hit.length === 1) f.propId = hit[0].id; else flag('villa', hit.length ? `"${L.villa.slice(0, 40)}" fits ${hit.length} villas, pick one` : `No villa found for "${L.villa.slice(0, 40)}"`); }
    if (L.arrival) f.arrival = L.arrival;
    if (L.notes) f.notes = L.notes;
    if (L.billName) f.billName = L.billName;
    if (L.billAddr) f.billAddr = L.billAddr;
    if (L.gstin) { f.gstin = L.gstin.toUpperCase().replace(/\s/g, ''); if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(f.gstin)) flag('gstin', 'GST number should be 15 characters, check it'); }
    const pf = String(L.platform || '').toLowerCase();
    f.platform = /airbnb/.test(pf) ? 'airbnb' : /booking\.?\s?com/.test(pf) ? 'booking_com' : /agoda/.test(pf) ? 'agoda' : /mmt|make\s?my|goibibo/.test(pf) ? 'mmt_goibibo' : '';
    return { f, check };
  }

  // A filled form, not an empty one and not normal chat.
  function isForm(text) {
    if (!/check\s*-?\s*in|dates?/i.test(text || '')) return false;
    const L = lines(text);
    return !!(L.checkin || L.both) && !!(L.name || L.phone) && Object.keys(L).length >= 4;
  }

  const rs = n => '₹' + Number(n).toLocaleString('en-IN');
  function message(p = {}) {
    const row = (l, v) => `${l}: ${v || ''}`.trimEnd();
    return [
      'To confirm your booking, please fill in these details and send them back 🙏', '',
      row('Full name', p.name), row('Mobile number', p.phone), row('Email', p.email), '',
      row('Villa', p.villa), row('Check-in date (DD/MM/YYYY)', dmy(p.checkin)), row('Check-out date (DD/MM/YYYY)', dmy(p.checkout)),
      row('Adults', p.adults), row('Kids', p.kids), row('Arrival time', ''), '',
      row('Total amount', p.total ? rs(p.total) : ''), row('Advance paid', ''), row('Balance at check-in', ''), '',
      row('Special request', ''), '',
      'Only if you need a GST bill:', row('Company name', ''), row('GST number', ''), row('Billing address', ''), '',
      'Please also send the payment screenshot and an ID photo of each adult.',
    ].join('\n');
  }
  return { read, isForm, message, dmy, nightsOf };
})();
if (typeof module !== 'undefined') module.exports = sdBk;

if (typeof document !== 'undefined') {
  const el = id => document.getElementById(id);
  const ist = d => new Date(d || Date.now()).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  // 📎 → Booking details: what we already know is filled in, the guest writes the rest.
  window.waBookingForm = async () => {
    waAttClose();
    const l = WA.byId[WA.active], input = el('wa-input'); if (!l) return;
    if (input.disabled) { showAdminToast('24h window is closed. Send a template first.', 'error'); return; }
    if (input.value.trim() && !confirm('Replace the text you have typed?')) return;
    const p = { name: /\p{L}{2}/u.test(l.name || '') ? l.name : '', phone: String(l.phone || '').replace(/^91(?=\d{10}$)/, '') };
    try {
      const all = (await api.waQuotes(l.id)).filter(q => q.checkin >= ist());
      const last = all[0], same = last ? all.filter(q => q.checkin === last.checkin && q.checkout === last.checkout) : [];
      if (last) { p.checkin = last.checkin; p.checkout = last.checkout; }
      // Several villas were offered: the guest has to say which one.
      if (last && new Set(same.map(q => q.property_id)).size === 1) { p.villa = last.property_name; p.total = last.total; }
    } catch { /* without a quote these lines stay empty */ }
    if (WA.active !== l.id) return;
    input.value = sdBk.message(p);
    input.classList.add('tall'); waInputChange(input);
    input.focus(); input.setSelectionRange(0, 0); input.scrollTop = 0;
  };

  // Tap a filled message → Add booking.
  window.waBookingFrom = id => {
    const m = WA.msgs.find(x => x.id === id), l = WA.byId[WA.active]; if (!m || !l) return;
    openAddBookingModal();
    abFillFrom(m.text, { today: ist(m.created_at), phone: String(l.phone || '').replace(/^91(?=\d{10}$)/, ''), email: l.email, whatsapp: true });
  };
  window.abPasteFill = () => {
    const t = el('ab-paste-text').value;
    if (!t.trim()) { showAdminToast('Paste the details first', 'error'); return; }
    abFillFrom(t, {});
  };

  const FIELD = { name: 'ab-name', phone: 'ab-phone', email: 'ab-email', villa: 'ab-property', checkin: 'ab-checkin', checkout: 'ab-checkout', guests: 'ab-guests', total: 'ab-amount', advance: 'ab-advance', net: 'ab-net-payout', tax: 'ab-remitted-tax', gstin: 'ab-gstin' };
  window.abFillFrom = (text, ctx) => {
    const now = ist(), { f, check } = sdBk.read(text, { today: ctx.today || now, now, props: properties });
    const set = (id, v) => { el(id).value = v ?? ''; };
    abAdv = f.advance ?? '';
    set('ab-name', f.name); set('ab-phone', f.phone || ctx.phone); set('ab-email', f.email || ctx.email);
    el('ab-property').innerHTML = '<option value="">Select villa</option>' + properties.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    set('ab-property', f.propId); set('ab-checkin', f.checkin); set('ab-checkout', f.checkout);
    set('ab-guests', f.guests); set('ab-amount', f.total);
    set('ab-source', f.platform || (ctx.whatsapp ? 'whatsapp' : 'direct'));
    set('ab-net-payout', f.net); set('ab-remitted-tax', f.tax);
    set('ab-bill-name', f.billName); set('ab-gstin', f.gstin); set('ab-bill-addr', f.billAddr);
    el('ab-bill').open = !!(f.billName || f.gstin || f.billAddr);
    set('ab-notes', [f.arrival && `Arrival: ${f.arrival}`, f.kids && `${f.adults} adults, ${f.kids} kids`, f.notes].filter(Boolean).join('. '));
    abToggleOTA(); abCalcAmount();

    const need = [['name', 'Guest name'], ['villa', 'Villa'], ['checkin', 'Check-in'], ['checkout', 'Check-out'], ['guests', 'Guests'], ['total', 'Total amount'], ['advance', 'Advance']];
    const has = { ...f, villa: f.propId }, missing = need.filter(([k]) => has[k] == null || has[k] === '');
    Object.values(FIELD).forEach(id => el(id).classList.remove('ab-miss', 'ab-look'));
    check.forEach(c => FIELD[c.k] && el(FIELD[c.k]).classList.add('ab-look'));
    missing.forEach(([k]) => el(FIELD[k]).classList.add('ab-miss'));
    const inr = n => '₹' + n.toLocaleString('en-IN'), notes = check.map(c => c.why);
    if (f.summed) notes.unshift(`Total ${inr(f.total)} = advance ${inr(f.advance)} + balance ${inr(f.balance)}`);
    if (f.phone && ctx.phone && f.phone !== ctx.phone) notes.push('Mobile number is different from this chat');
    el('ab-read').innerHTML = `<b>${missing.length || check.length ? 'Form filled. Please check:' : '✅ Form filled. Check once, then save.'}</b>`
      + (missing.length ? `<div class="m">Not in the message: ${missing.map(x => x[1]).join(', ')}</div>` : '') + notes.map(n => `<div>• ${esc(n)}</div>`).join('');
    el('ab-read').className = missing.length || check.length ? 'on warn' : 'on';
    el('ab-paste').open = false;
    el('ab-read').scrollIntoView({ block: 'nearest' });
  };
  // A marked field is fine once someone has edited it.
  document.addEventListener('input', e => e.target.closest?.('#ab-form') && e.target.classList.remove('ab-miss', 'ab-look'));
}
