// Reads check-in, check-out and guest count out of a guest's messages (English
// + Hinglish). Strict on purpose: anything that could mean two things comes
// back as unclear, because a quote is prepared from the answer.
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PEOPLE = '(?:people|persons?|pax|guests?|members?|log|logo|friends?|ppl|adults?|kids?|child(?:ren)?|bachch?[ea]|bacch?[ea]|couples?|girls?|boys?|ladies|gents)';
const NOT_DATE = `(?!\\s*(?:\\+\\s*)?(?:${PEOPLE}|bhk|bed|rooms?|nights?|days?|raat|k\\b|lakh|villas?)|\\d)`;
const D = '(\\d{1,2})(?:\\s?(?:st|nd|rd|th))?';
const SEP = '\\s*(?:-|–|—|to|till|until|se|and|&|aur)\\s*';
const YEAR = `(?:\\s*,?\\s*(20\\d{2}))?`;
const MAX_NIGHTS = 30;

const iso = (y, m, d) => {
  const x = new Date(Date.UTC(y, m, d));
  return x.getUTCMonth() === m && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
};
const plus = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const nightsOf = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const mon = s => MON.indexOf(s.slice(0, 3).toLowerCase());

// No year said = the next time that date comes round.
function resolve(d, m, y, today) {
  if (y) return iso(+y < 100 ? 2000 + +y : +y, m, d);
  const t = +today.slice(0, 4), a = iso(t, m, d);
  return a && a >= today ? a : iso(t + 1, m, d) || a;
}

// → [{ in, out }] for ranges, [{ day, label }] for single dates, { bad } for nonsense.
function dates(text, today) {
  let t = text;
  const found = [];
  const eat = (re, fn) => { t = t.replace(re, (...a) => { const at = a.find((x, i) => i > 0 && typeof x === 'number'); const r = fn(a); if (!r) return a[0]; found.push({ at, len: a[0].length, ...r }); return ' '.repeat(a[0].length); }); };
  const range = (d1, m1, d2, m2, y) => {
    const b = resolve(d2, m2, y, today);
    let a = resolve(d1, m1, y, today);
    if (y && a && b && a > b) a = iso(+y - 1, m1, d1);
    return a && b && a < b ? { in: a, out: b } : { bad: true };
  };
  // 14-16 Jan
  eat(new RegExp(`(?<!['’])\\b${D}${SEP}${D}\\s*(?:of\\s+)?${MONTH}\\b${YEAR}`, 'gi'), ([, a, b, m, y]) => range(+a, mon(m), +b, mon(m), y));
  // Jan 14-16
  eat(new RegExp(`\\b${MONTH}\\s+${D}${SEP}${D}${NOT_DATE}\\b(?!\\s*${MONTH}\\b)${YEAR}`, 'gi'), ([, m, a, b, y]) => range(+a, mon(m), +b, mon(m), y));
  // 14 Jan to 16
  eat(new RegExp(`\\b${D}\\s*(?:of\\s+)?${MONTH}\\s*(?:-|–|to|till|se)\\s*${D}${NOT_DATE}\\b(?!\\s*(?:of\\s+)?${MONTH}\\b)(?![/.])${YEAR}`, 'gi'), ([, a, m, b, y]) => range(+a, mon(m), +b, mon(m), y));
  const single = day => (day ? { day } : { bad: true });
  eat(new RegExp(`\\b${D}[\\s.,-]*(?:of\\s+)?${MONTH}\\b(?!\\s+(?:be|come|join|not|also|have)\\b)(?:[\\s.,'’-]*(20\\d{2})|\\s*['’](\\d{2})\\b)?`, 'gi'), ([, d, m, y, yy]) => single(resolve(+d, mon(m), y || (typeof yy === 'string' ? yy : null), today)));
  eat(new RegExp(`\\b${MONTH}\\s*${D}${NOT_DATE}\\b${YEAR}`, 'gi'), ([, m, d, y]) => single(resolve(+d, mon(m), y, today)));
  eat(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, ([, y, m, d]) => single(iso(+y, +m - 1, +d)));
  eat(/\b(\d{1,2})([/.-])(\d{1,2})\2(20\d{2}|\d{2})\b/g, ([, d, , m, y]) => single(iso(+y < 100 ? 2000 + +y : +y, +m - 1, +d)));
  eat(new RegExp(`\\b(\\d{1,2})/(\\d{1,2})(?![/\\d])${NOT_DATE}`, 'g'), ([all, d, m]) => (all === '24/7' ? null : single(+m >= 1 && +m <= 12 ? resolve(+d, +m - 1, null, today) : null)));
  // "Tomorrow" counts only where it is clearly about the stay ("will tell you tomorrow" is not).
  eat(/\b(check\s*-?\s*in[^\n\d]{0,14}?|for\s+|from\s+)(today|tomorrow|aaj|kal)\b|\b(aaj|kal)\s+(?:ke liye|se)\b/gi, ([, , w, h]) => single(/tom|kal/i.test(w || h) ? plus(today, 1) : today));
  found.sort((a, b) => a.at - b.at);
  // Label = the last check-in / check-out word before the date on that line or the one above.
  for (const f of found) {
    if (!f.day) continue;
    const before = text.slice(Math.max(0, f.at - 40), f.at).split('\n').slice(-2).join('\n') + text.slice(f.at, f.at + f.len);
    const all = [...before.matchAll(/check\s*-?\s*(in|out)\b|\b(arriv|depart|leav)/gi)];
    const l = all[all.length - 1];
    if (l) f.label = /out/i.test(l[1] || '') || /depart|leav/i.test(l[2] || '') ? 'out' : 'in';
  }
  return { found, rest: t };
}

const WORDS = { one: 1, a: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, six: 6, seven: 7 };
function nights(text) {
  const m = text.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|ek|do|teen|char)\s*-?\s*(?:nights?|raat|n(?=\s*\/?\s*\d+\s*d\b))\b/i);
  const n = m ? WORDS[m[1].toLowerCase()] || +m[1] : 0;
  return n >= 1 && n <= MAX_NIGHTS ? n : 0;
}

// Upper end of "10-12 people", so the villa is never too small.
const NUM = '(\\d{1,3})(?:\\s*(?:-|–|to|/|or|ya)\\s*(\\d{1,3}))?\\s*\\+?';
const num = m => (m ? Math.max(+m[1], +(m[2] || 0)) : null);
function people(text) {
  const after = w => text.match(new RegExp(`\\b${NUM}\\s*(?:${w})\\b`, 'i'));
  // "Adults: 5". Used-up numbers are blanked, so "Adults: 5 Kids: 2" is not read as 5 kids.
  const label = w => {
    const m = text.match(new RegExp(`(?<!\\d[ \\t]*)\\b(?:${w})\\b(?:\\s*\\([^)\\n]{0,20}\\))?(?:[ \\t]*(?:[:=–-]|are|is|\\n)\\s*|[ \\t]+)${NUM}(?!\\d|[ \\t]*(?:bhk|bed|rooms?|days?|villas?|k\\b|[/.]\\d|st\\b|nd\\b|rd\\b|th\\b|nights?))`, 'i'));
    if (m) text = text.slice(0, m.index) + ' '.repeat(m[0].length) + text.slice(m.index + m[0].length);
    return m;
  };
  const ADULT = 'adults?|bade', KID = 'kids?|child(?:ren)?|bachch?[ea]|bacch?[ea]|infants?';
  const la = label(ADULT), lk = label(KID), lt = label('(?:no\\.?|number) of (?:guests?|people|persons?)|guests?|pax|persons?|people');
  const adults = num(la || after(ADULT));
  let kids = num(lk || after(KID));
  if (kids === null && (new RegExp(`\\b(?:no|without|0)\\s+(?:${KID})\\b`, 'i').test(text) || new RegExp(`\\b(?:${KID})\\b(?:\\s*\\([^)\\n]{0,20}\\))?\\s*[:=–-]?\\s*(?:no|nil|none|nahi|na)\\b`, 'i').test(text))) kids = 0;
  let total = num(text.match(new RegExp(`\\btotal\\s*(?:[:=-]|of|are|is)?\\s*${NUM}(?!\\s*(?:nights?|days?|rs|k\\b|[/,.]?\\d))`, 'i')))
    ?? num(lt) ?? num(after('people|persons?|pax|guests?|members?|log|logo|ppl'))
    ?? num(text.match(/\bfamily of\s+(\d{1,2})()\b/i)) ?? num(text.match(/\bwe\s+are\s+(\d{1,3})()\b(?!\s*(?:nights?|days?|famil|couple))/i));
  if (total === null && adults === null) {
    const c = after('couples?'); const f = text.match(/(\b(?:and|with|aur|plus)\s+(?:my\s+)?)?\b(\d{1,3})\s*friends\b/i);
    if (c) total = num(c) * 2;
    else if (/\bwe\s+are\s+a\s+couple\b|\bjust\s+(?:a|1|one)\s+couple\b/i.test(text)) total = 2;
    else if (f && !f[1]) total = +f[2];
  }
  return { adults, kids, total, incl: /\bincl/i.test(text) };
}

// messages: [{ text, at }] oldest first. Later facts replace earlier ones.
function read(messages, today) {
  const s = { in: null, out: null, n: 0, adults: null, kids: null, total: null, unclear: false, at: null };
  for (const m of messages) {
    const text = String(m.text || '').split('\n').filter(l => !/^\s*>/.test(l)).join('\n');
    if (!text.trim()) continue;
    let used = false;
    const { found: f, rest: left } = dates(text, today), n = nights(text);
    if (f.length) {
      used = true;
      const ranges = [...new Map(f.filter(x => x.in).map(x => [x.in + x.out, x])).values()];
      const singles = f.filter(x => x.day), free = singles.filter(x => !x.label);
      const li = [...new Set(singles.filter(x => x.label === 'in').map(x => x.day))], lo = [...new Set(singles.filter(x => x.label === 'out').map(x => x.day))];
      const known = d => d === s.in || d === s.out;
      if (f.some(x => x.bad) || ranges.length > 1 || li.length > 1 || lo.length > 1 || (ranges.length && singles.some(x => ![ranges[0].in, ranges[0].out].includes(x.day)))) s.unclear = true;
      else if (ranges.length) Object.assign(s, { in: ranges[0].in, out: ranges[0].out, n: 0, unclear: false });
      else if (li.length || lo.length) {
        if (li.length) { if (s.in && s.in !== li[0] && !lo.length) { s.out = null; } s.in = li[0]; }
        if (lo.length) { s.out = lo[0]; s.n = 0; }
        const rest = free.filter(x => !known(x.day));
        if (li.length && !lo.length && rest.length === 1 && rest[0].day > s.in) s.out = rest[0].day;
        else if (rest.length) s.unclear = true;
        else if (li.length && lo.length) s.unclear = false;
      } else {
        const d = [...new Set(free.map(x => x.day))];
        if (d.length === 2 && d[0] < d[1]) Object.assign(s, { in: d[0], out: d[1], n: 0, unclear: false });
        else if (d.length === 1 && known(d[0])) { /* said again */ }
        else if (d.length === 1 && s.in && !s.out && !s.n && d[0] > s.in) s.out = d[0];
        else if (d.length === 1 && !s.in) s.in = d[0];
        else if (d.length === 1 && n) Object.assign(s, { in: d[0], out: null, unclear: false });
        else s.unclear = true;
      }
    }
    if (n) { used = true; s.n = n; if (s.in && s.out && nightsOf(s.in, s.out) !== n) { if (f.length) s.unclear = true; else s.out = null; } }
    const p = people(left);
    if (p.total !== null || p.adults !== null || p.kids !== null) {
      used = true;
      if (p.total !== null) {
        // "6 people 2 kids" adds up; "8 people including 2 kids" doesn't.
        s.adults = p.adults; s.kids = p.kids;
        s.total = p.adults !== null || p.incl ? Math.max(p.total, p.adults || 0) : p.total + (p.kids || 0);
      } else {
        if (p.adults !== null) { s.adults = p.adults; s.total = null; }
        if (p.kids !== null) { if (s.total !== null && s.adults === null) s.total += p.kids - (s.kids || 0); s.kids = p.kids; }
      }
    }
    if (used) s.at = m.at || null;
  }
  const checkin = s.in, checkout = s.out || (s.in && s.n ? plus(s.in, s.n) : null);
  const guests = s.total !== null ? s.total : s.adults !== null ? s.adults + (s.kids || 0) : null;
  const ok = !s.unclear && !!checkin && !!checkout && checkin >= today && checkout > checkin && nightsOf(checkin, checkout) <= MAX_NIGHTS && guests >= 1 && guests <= 200;
  return { ok, unclear: s.unclear, checkin, checkout, guests, adults: s.adults, kids: s.kids, at: s.at };
}

module.exports = { read };
