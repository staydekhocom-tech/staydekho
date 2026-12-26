// New home page. Villas and reviews come from the live public API; nothing here is typed by hand.
(async function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = n => '₹' + Number(n).toLocaleString('en-IN');
  const local = /^(localhost|127\.)/.test(location.hostname);   // the villa address only exists on the live site
  const base = local ? 'https://api.staydekho.com/api' : API;
  const get = p => fetch(base + p).then(r => r.ok ? r.json() : Promise.reject(new Error(r.status)));
  const svg = d => `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const PIN = svg('<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>');
  const BED = svg('<path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9"/>');
  const BATH = svg('<path d="M9 6 6.5 3.5C5 2.5 4 3.3 4 4.5V17a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M2 12h20"/>');
  const USR = svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/>');

  let all = [], top = [];
  const price = p => Number(p.today_price || p.price);
  const cap = p => Number(p.max_guests || p.guests) || 0;
  const has = (p, t) => (p.property_types || []).includes(t);
  const pool = p => has(p, 'pool') && (p.amenities || []).some(a => /pool/i.test(a));
  const ownPool = p => pool(p) && /private[^|]*pool/i.test([p.title, ...(p.amenities || [])].join(' | '));
  const ownPhoto = p => /res\.cloudinary\.com/.test(p.main_image || '');
  const name = p => String(p.title || p.name).split('|')[0].replace(/\s+by staydekho\s*$/i, '').replace(/(\d+)\s*bhk/gi, '$1BHK').trim();

  // Card photos picked by eye, because most photos carry the category "Exterior" in admin: the pool first,
  // then the best interiors and bedrooms. One deleted in admin is skipped; a villa not listed keeps its own order.
  const SHOTS = {
    '2-bhk-private-pool-villa-in-badi-udaipur': ['szwwsmykhgzfrw8yhiac', 'iilhc8m25rv4yfnu6guc', 'xocitom9fue84m6brzwz', 'dzmggopgjuqtp3kr0jv2', 'iygwh0fbqmvtkum2ckd4'],
    '4bhk-jungle-escape-udaipur': ['w7tpslx4ueck01ttx37f', 'druvriweduystbbdviqt', 'stamb8wpepazeupprhc3', 'bnrmnvvh5udgpfaodbzk', 'lfy5frp25mdh6dniz8ng'],
    'rooftop-reserve-udaipur': ['qk9vqubld7ab2jywa0vs', 'zowiuhhfcng3lsx34acf', 'zj9zdhiuixvfl72qyzlx', 'yt4rjsn1e83zzlm37sho', 'twvtgcgjrs0ejvx51trw'],
    'hilltop-haven-udaipur': ['nmxojwash8ofascxtyrr', 'iuu31ysu0oztgxzdiahe', 'mdnfoxeppbfnagxsg4dw', 'yf33gh9vjcr6uc0o7jxo', 'wrmfiwxfl0cpvyypmfeb', 'mobkcigxyx9lxqmccdmn', 'ts4cjdfxymj0cjs4dek8'],
    'indra-valley-udaipur': ['tsviyw7evj821dgmqeqq', 'tz353njfzqhcud0wjxff', 'j6u9bztlawwnur30eubm'],
    'jawai-dam-stay': ['j6dl9q9zpibyxzb2aw0n', 'lyfeqdnakoojf3ymj0sn', 'ybtnzqdzocuzx0twcw3j', 'yczm7g009rlsanoq644o'],
    'gruham-stays-udaipur': ['ht06iwtfvqrjmhu0kfuz', 'u1gadrgzt0fl6mfvnwk3', 'y2ulr9lkhavcus8qh7wr', 'smcgqipym0mi8muis1xc'],
    'karni-nivvas-udaipur': ['qhhla9kravwie8uykkdb', 'p2aj8fh98jj9vxz3guom', 'jefxhhk593newdc6aen8', 'gvin9xgpqqzedfd5zxtj'],
    'kanhaiya-homestay-4bhk-entire-ground-floor-udaipur': ['rahwbm3wjeskdq2d0mgz', 'vsirguecs4dqylyq0ckh', 'uyjvg2tdewoybnifspej', 'jw85kpmce3t6g0q50zrv'],
    'kanhaiya-homestay-4bhk-first-floor-suite-udaipur': ['fcfiggzpkkc4xforyna3', 'tolxqzntlzs2shxhcg93', 'xgoaegchzjpy2dxfstnk', 'haunvlsu0k0fgcien9ey', 's05dv7ryhnceqm5kmkvn'],
    'kanhaiya-homestay-8bhk-entire-villa-udaipur': ['avbml161wrwyjhbykaiv', 'a587g4w3mzpv1mljahbh', 'rkmxdqoiyteapmwptdco', 'uhpatxxz9lpyhhtgvrbf', 'idmkephaswydgbik7q95', 'gxkgkdgmyt8lcrxocwiu'],
    '2bhk-city-centre-private-floor-udaipur': ['gdoha171rrljif4ehzuu', 'kxm5jjh0itlqdnyjp3bf', 'dcoj6gldzhb4hhtvwoc0', 'e00p0qkpm6ng2hnhqrjz'],
    'saptlata-villa-2bhk-udaipur': ['wqnevbszexp5e1sqfncd', 'ekzi6jixurdyqpz90szn', 'vlatpqwwb96qwrc4kdwk', 'udz5eqxy3ssjoxz3au1b'],
    'amloak-house-udaipur': ['spj4npceksqse4umrll3', 'a64xk4jecagyoioahfi0', 'omlt1hmktzohagkf1zzy', 'qyi28pdd8mpw4zxxah09'],
  };
  function shots(p) {
    const list = (SHOTS[p.slug] || []).map(id => (p.images || []).find(u => String(u).includes(id))).filter(Boolean);
    return list.length > 1 ? { ...p, main_image: list[0], images: list, categorized_images: [] } : p;
  }
  function card(q) {
    const p = shots(q);
    const tag = ownPool(p) ? 'Private pool' : pool(p) ? 'Pool' : cap(p) >= 12 ? 'Big group' : '';
    return `<a class="property-card" href="${p.slug ? (local ? 'https://www.staydekho.com' : '') + '/villas/' + esc(p.slug) : 'property.html?id=' + esc(p.id || p._id)}">
      <div class="card-img-wrap" ${cardPhotos(p)}><img src="${esc(cldUrl(p.main_image, cardImgWidth()))}" alt="${esc(name(p))}, ${esc(p.location)}" loading="lazy"/>${tag ? `<span class="hn-tag">${tag}</span>` : ''}</div>
      <div class="card-body">
        <div class="card-title" title="${esc(p.title)}">${esc(name(p))}</div>
        <div class="card-location">${PIN} ${esc(p.location)}</div>
        <div class="card-meta"><span>${BED} ${p.beds}<b> Bed${p.beds == 1 ? '' : 's'}</b></span>${cap(p) > 1 ? `<span>${USR} <b>Up to </b>${cap(p)}</span>` : ''}<span>${BATH} ${p.baths}<b> Bath${p.baths == 1 ? '' : 's'}</b></span></div>
        <div class="card-footer"><div class="card-price">${inr(price(p))} <span>/ night</span></div>${Number(p.rating) ? `<div class="card-rating">★ ${Number(p.rating).toFixed(1)}</div>` : ''}</div>
      </div></a>`;
  }
  const fill = (id, list) => { const el = $(id); el.innerHTML = list.map(card).join(''); el.closest('.hn-sec').hidden = !list.length; glide(el); };

  // Rows may share villas, but what you see first in each row is not in any other row.
  // The rows with the fewest choices pick first, starting with villas that fit nowhere else.
  function openings(rows, show = 4) {
    const used = new Set(), out = {}, fits = p => rows.filter(r => r.list.includes(p)).length;
    [...rows].sort((a, b) => a.list.length - b.list.length).forEach(r => {
      const own = new Set(r.list.filter(p => !used.has(p)).sort((a, b) => fits(a) - fits(b)).slice(0, show));
      own.forEach(p => used.add(p));
      out[r.id] = [...r.list.filter(p => own.has(p)), ...r.list.filter(p => !own.has(p))];
    });
    return out;
  }

  // ── Rows that move on their own: a slow, endless line. It waits while someone touches, hovers or tabs through it ──
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const lines = new Map();
  const near = 'IntersectionObserver' in window && new IntersectionObserver(es => es.forEach(e => {
    const l = lines.get(e.target); if (!l) return;
    if (e.isIntersecting && !l.on) l.hold = Math.max(l.hold, performance.now() + 2500);   // let the first view be seen
    l.on = e.isIntersecting;
  }), { threshold: .4 });
  function glide(el) {
    el.scrollLeft = 0; el.classList.remove('gliding');
    const l = lines.get(el) || { on: false, over: false, tab: false };
    l.x = 0; l.hold = performance.now() + 2500; l.w = 0;
    if (calm.matches || !near || el.scrollWidth <= el.clientWidth + 8) { lines.delete(el); near && near.unobserve(el); return; }
    const first = [...el.children];
    const copy = () => first.forEach(c => { const k = c.cloneNode(true); k.setAttribute('aria-hidden', 'true'); k.tabIndex = -1; el.append(k); });
    copy(); el.classList.add('gliding');
    l.w = () => el.children[first.length].offsetLeft - el.children[0].offsetLeft;
    for (let n = Math.ceil(Math.max(el.clientWidth, screen.width) / l.w()); n > 1; n--) copy();   // a short row still fills a wide screen to its edge
    if (!lines.has(el)) {
      lines.set(el, l); near.observe(el);
      if (!el.dataset.wired) {
        el.dataset.wired = 1;
        const me = () => lines.get(el) || {}, wait = () => { me().hold = performance.now() + 3500; };
        ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach(t => el.addEventListener(t, wait, { passive: true }));
        el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') me().over = true; });
        el.addEventListener('pointerleave', () => { me().over = false; });
        el.addEventListener('focusin', e => { me().tab = e.target.matches(':focus-visible'); });
        el.addEventListener('focusout', () => { me().tab = false; });
      }
    }
  }
  let last = 0;
  requestAnimationFrame(function step(now) {
    const dt = Math.min(50, now - last); last = now;
    lines.forEach((l, el) => {
      if (!l.on) return;
      const at = el.scrollLeft, w = l.w();
      if (Math.abs(at - l.x) > 2) { l.x = at; l.hold = Math.max(l.hold, now + 1500); }   // someone moved it, or it is still coasting
      if (l.x >= w && l.x >= w + parseFloat(getComputedStyle(el).paddingLeft)) { l.x -= w; el.scrollLeft = l.x; }   // past the side margin, so the jump is not seen
      if (l.over || l.tab || now < l.hold) return;
      l.x += dt * (innerWidth <= 700 ? .024 : .032);
      el.scrollLeft = l.x;
    });
    requestAnimationFrame(step);
  });

  const FILTERS = { all: () => true, pool, big: p => cap(p) >= 10, party: p => has(p, 'party'), small: p => price(p) < 7000 };
  document.querySelectorAll('.hn-chip[data-f]').forEach(b => b.onclick = () => {
    document.querySelectorAll('.hn-chip[data-f]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    fill('row-top', b.dataset.f === 'all' ? top : all.filter(FILTERS[b.dataset.f]));
  });

  // ── Sheets ──
  const day = (n, from) => { const d = from ? new Date(from + 'T12:00') : new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  document.querySelectorAll('form[data-dates]').forEach(f => {
    const a = f.elements.checkin, b = f.elements.checkout; a.min = day(0); b.min = day(1);
    a.onchange = () => { if (!a.value) return; b.min = day(1, a.value); if (b.value && b.value <= a.value) b.value = b.min; };
  });
  document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.open === 'search' && innerWidth > 700) return $('bar').elements.checkin.focus();
    $('sheet-' + b.dataset.open).showModal(); fit();
  }));
  document.querySelectorAll('.hn-sheet').forEach(d => d.addEventListener('click', e => { if (e.target === d || e.target.closest('.hn-x')) d.close(); }));

  function search(e) {
    e.preventDefault(); const f = e.target.elements, q = new URLSearchParams();
    for (const [k, n] of [['q', 'q'], ['checkin', 'checkin'], ['checkout', 'checkout'], ['guests', 'guests']]) if (f[n]?.value) q.set(k, f[n].value);
    location.href = 'listings.html?' + q;
  }
  $('bar').onsubmit = search; $('form-search').onsubmit = search;

  const offer = $('form-offer');
  function fit() {
    const g = Number(offer.guests.value) || 1, b = Number(offer.budget.value);
    $('offer-price').textContent = inr(b);
    const big = all.filter(p => cap(p) >= g), ok = big.filter(p => price(p) <= b), low = Math.min(...big.map(price));
    $('offer-fit').textContent = !all.length ? 'Tell us your price and we will find the closest villa.'
      : !big.length ? `For ${g} guests we can join villas together. Send it and we will plan it with you.`
      : ok.length ? `${ok.length} ${ok.length === 1 ? 'villa fits' : 'villas fit'} ${g} guests at this price.`
      : `Villas for ${g} guests start at ${inr(low)}. Send your price anyway, we will tell you what is possible.`;
  }
  offer.oninput = fit;
  offer.onsubmit = e => {
    e.preventDefault();
    const { checkin: a, checkout: b, guests: g, budget: p } = offer.elements;
    if (!a.value || !b.value || b.value <= a.value) { $('offer-err').textContent = 'Pick your check-in and check-out dates.'; return; }
    $('offer-err').textContent = '';
    const d = v => new Date(v + 'T12:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    window.open(SD.waUrl(`Hi StayDekho! I want to name my price.\nCheck-in: ${d(a.value)}\nCheck-out: ${d(b.value)}\nGuests: ${g.value}\nMy price: ${inr(p.value)} per night`), '_blank', 'noopener');
  };
  document.querySelectorAll('[data-wa]').forEach(a => { a.href = SD.waUrl(a.dataset.wa); });
  if (typeof isLoggedIn === 'function' && isLoggedIn()) { $('dock-me').href = isAdmin() ? 'admin.html' : 'guest-dashboard.html'; $('dock-me').lastChild.textContent = 'Account'; }

  // Phones: the header stays on top; only the bottom bar leaves while someone reads down the page
  let lastY = scrollY;
  const dock = () => {
    const y = Math.max(0, scrollY), phone = innerWidth <= 768, away = on => document.body.classList.toggle('away', on);
    if (!phone || y < 90 || y + innerHeight > document.documentElement.scrollHeight - 40) away(false);
    else if (Math.abs(y - lastY) < 8) return;   // a resting thumb is not a scroll
    else away(y > lastY);
    lastY = y;
  };
  addEventListener('scroll', dock, { passive: true }); dock();


  // ── The chat: the same messages guests get from us (auto-reply, waQuote.buildText, quote link,
  // booking confirmation), for a villa that is really free on those dates, at its real total ──
  const GOOD = [[/pool/i, 'Private pool', /private/i, 'Swimming pool'], [/jacuzzi/i, 'Jacuzzi'], [/bonfire/i, 'Bonfire'], [/garden|lawn/i, 'Garden'], [/rooftop/i, 'Rooftop'], [/kitchen/i, 'Kitchen'], [/air condition|\bac\b/i, 'AC'], [/wi-?fi/i, 'WiFi']];
  const perks = p => GOOD.map(([re, label, strict, other]) => {
    const hit = (p.amenities || []).filter(x => re.test(x));
    return !hit.length ? '' : strict && !hit.some(x => strict.test(x)) ? other : label;
  }).filter(Boolean).slice(0, 4);
  const until = n => { const d = new Date(); d.setDate(d.getDate() + n); return day(0, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); };

  async function freeTrip(p) {
    const id = p._id || p.id, [{ booked = [] }, { date_prices = [] }] = await Promise.all([get(`/properties/${id}/availability`), get(`/properties/${id}/date-prices`)]);
    const rate = new Map(date_prices.map(r => [r.date, r]));
    for (let n = 7 + (12 - new Date().getDay()) % 7; n < 60; n += 7) {   // Fridays, from next week on
      const nights = [until(n), until(n + 1)], out = until(n + 2);
      if (booked.some(b => b.checkin < out && b.checkout > nights[0]) || nights.some(d => rate.get(d)?.blocked)) continue;
      const base = nights.reduce((t, d) => t + Number(rate.get(d)?.price || p.price), 0);
      return { from: nights[0], to: out, total: base + Math.round(base * (base / 2 > 7500 ? .18 : .05)) };   // GST as in stayQuote.js
    }
    return null;
  }

  async function chat() {
    const box = $('chat'), feed = $('chat-feed');
    const able = all.filter(p => ownPhoto(p) && cap(p) >= 5).sort(() => Math.random() - .5);
    let p, t;
    for (p of able.slice(0, 4)) { t = await freeTrip(p).catch(() => null); if (t) break; }
    if (!t) return;
    const on = d => new Date(d + 'T12:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const guests = Math.min(cap(p), 10), villa = `<b>${esc(name(p))}</b>`, img = shots(p).main_image;
    const msgs = [
      [1, 'Hi StayDekho! I want to enquire about your properties.'],
      [0, 'Thank you for contacting StayDekho 😊<br/>Kindly share<br/><br/>Check-in date:<br/>Check-out date:<br/>Number of adults:<br/>Kids (if any):<br/>Group type: Family / Friends<br/><br/>So I can check availability'],
      [1, `Check-in ${on(t.from)}<br/>Check-out ${on(t.to)}<br/>${guests} adults, family`],
      [0, `<img src="${esc(cldUrl(img, 480))}" alt=""/>${villa} 🏡<br/>📅 ${on(t.from)} – ${on(t.to)} · 2 nights · ${guests} guests<br/>🛏️ ${[`${p.beds} bedroom${p.beds == 1 ? '' : 's'}`, ...perks(p).map(esc)].join(' · ')}<br/><br/>💰 Total: <b>${inr(t.total)}</b> (GST included)<br/>Advance to book: ${inr(Math.round(t.total * .3))}`],
      [0, '📋 <b>Your full quote in one place</b><br/>All photos, amenities, house rules and total price:<span class="hn-link">www.staydekho.com/q/…</span>'],
      [1, 'Looks good, paid the advance 👍'],
      [0, `Your booking at ${villa} is confirmed! 🏠<br/><br/>📅 Check-in: ${on(t.from)}<br/>📅 Check-out: ${on(t.to)}<br/>🌙 2 nights | ${guests} guests<br/><br/>Thank you for choosing StayDekho!`],
    ];
    const at = ['11:02', '11:03', '11:06', '11:09', '11:09', '11:21', '11:22'];
    const tick = '<svg width="15" height="10" viewBox="0 0 18 11" fill="none" stroke="#3b9fd8" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m1 6 3.500 3.500L11 2M8 8.500l1 1L15.500 2"/></svg>';
    feed.innerHTML = '<span class="hn-day">Today</span>' + msgs.map(([me, html], i) => `<div class="hn-msg${me ? ' me' : ''}">${html}<time>${at[i]} am${me ? tick : ''}</time></div>`).join('');
    const items = [...feed.querySelectorAll('.hn-msg')];
    if (calm.matches || !('IntersectionObserver' in window)) { feed.scrollTop = items[3].offsetTop - 12; return; }

    box.classList.add('live');
    let seen = false, wake = () => {};
    new IntersectionObserver(es => { seen = es[es.length - 1].isIntersecting; if (seen) wake(); }, { threshold: .3 }).observe(box);
    const wait = async ms => { await new Promise(r => setTimeout(r, ms)); if (!seen) await new Promise(r => { wake = r; }); };
    const down = to => feed.scrollTo({ top: to, behavior: 'smooth' });
    await wait(0);
    for (;;) {
      for (const [i, m] of items.entries()) {
        if (!msgs[i][0]) { box.classList.add('typing'); await wait(1300); box.classList.remove('typing'); }
        m.classList.add('in'); down(m.offsetTop + m.offsetHeight + 12 - feed.clientHeight);
        await wait(msgs[i][0] ? 1100 : i === 3 ? 4200 : 2600);
      }
      await wait(5000);
      items.forEach(m => m.classList.remove('in')); feed.scrollTop = 0; await wait(600);
    }
  }

  // ── Call and WhatsApp live in the header, so they are always at hand and never cover the page ──
  (function contact(tries = 0) {
    const cta = $('sd-float-cta'), slot = document.querySelector('.nav-auth-desktop');
    if (!cta || !slot) { if (tries < 40) setTimeout(contact, 100, tries + 1); return; }
    const small = matchMedia('(max-width:768px)');
    const place = () => (small.matches ? slot.after(cta) : slot.prepend(cta));
    small.addEventListener('change', place); place();
  })();

  // ── Data ──
  // Cities we are coming to: the list is edited in admin settings. Written twice so the line never ends.
  const villas = get('/properties').then(r => r.properties || []);
  Promise.all([get('/site-settings'), villas.catch(() => [])]).then(([r, have]) => {
    const d = (r.settings || r).marquee_destinations, places = ['udaipur', ...have.map(p => String(p.location || '').toLowerCase())];
    const list = (typeof d === 'string' ? JSON.parse(d) : d || []).filter(c => { const n = String(c).trim().toLowerCase(); return n && !places.some(x => x.includes(n)); });   // a city with a villa is not "upcoming"
    const chip = more => c => `<a class="dest-chip" href="listings.html?q=${encodeURIComponent(c)}"${more}>${PIN} ${esc(c)}</a>`;
    $('soon').innerHTML = list.map(chip('')).join('') + list.map(chip(' aria-hidden="true" tabindex="-1"')).join('');
    $('sec-soon').hidden = !list.length;
  }).catch(() => { $('sec-soon').hidden = true; });

  get('/reviews/featured').then(({ reviews = [] }) => {
    $('row-rev').innerHTML = reviews.filter(r => r.text).map(r => `<article class="hn-rev">
      ${r.image_url ? `<figure><img src="${esc(cldUrl(r.image_url, 480))}" alt="" loading="lazy"/><figcaption>${esc(r.property_name || 'StayDekho')}</figcaption></figure>` : ''}
      <div class="hn-who"><i>${esc((r.user_name || r.guest_name || 'G')[0].toUpperCase())}</i>${esc(r.user_name || r.guest_name || 'Guest')}</div>
      <div class="hn-stars" aria-label="${Number(r.rating) || 5} out of 5">${'★'.repeat(Number(r.rating) || 5)}</div>
      <p>${esc(r.text)}</p></article>`).join('');
    $('sec-rev').hidden = !reviews.length;
  }).catch(() => { $('sec-rev').hidden = true; });

  document.querySelectorAll('[data-faq]').forEach(b => b.onclick = () => {
    document.querySelectorAll('[data-faq]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    document.querySelectorAll('[data-group]').forEach(g => { g.hidden = g.dataset.group !== b.dataset.faq; });
  });

  try {
    all = (await villas).filter(ownPhoto);   // a villa with only a stock photo stays off this page until its real photos are uploaded
    all.sort((a, b) => ownPhoto(b) - ownPhoto(a) || (cap(b) > 3) - (cap(a) > 3) || pool(b) - pool(a));   // real photos first, group stays, then pools
    const ld = document.createElement('script'); ld.type = 'application/ld+json';   // tells Google which villas this page lists
    ld.textContent = JSON.stringify({ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Villas and homestays by StayDekho', itemListElement: all.filter(p => p.slug).map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: name(p), url: 'https://www.staydekho.com/villas/' + p.slug })) });
    document.head.append(ld);
    const kinds = { small: p => p.beds == 2 && !pool(p), pool: p => pool(p) && cap(p) > 3, mid: p => p.beds == 4 || p.beds == 5, big: p => p.beds >= 8 };
    document.querySelectorAll('[data-from]').forEach(e => { const low = Math.min(...all.filter(kinds[e.dataset.from]).map(price)); if (isFinite(low)) e.textContent = low.toLocaleString('en-IN'); });
    const by = f => all.filter(FILTERS[f]), show = openings([
      { id: 'top', list: all },
      { id: 'pool', list: by('pool') },
      { id: 'big', list: by('big').sort((a, b) => cap(b) - cap(a)) },
      { id: 'small', list: by('small').sort((a, b) => ownPhoto(b) - ownPhoto(a) || price(a) - price(b)) },
    ]);
    top = show.top;
    for (const id in show) fill('row-' + id, show[id]);
    const used = new Set();
    document.querySelectorAll('.hn-mood').forEach(m => {
      const p = all.find(x => ownPhoto(x) && (m.dataset.type === 'pool' ? pool(x) : has(x, m.dataset.type)) && !used.has(x._id));
      if (p) { used.add(p._id); m.insertAdjacentHTML('afterbegin', `<img src="${esc(cldUrl(p.main_image, 480))}" alt="" loading="lazy"/>`); }
    });
    chat();
    fit();
  } catch {
    ['pool', 'big', 'small'].forEach(id => { $('row-' + id).closest('.hn-sec').hidden = true; });
    $('row-top').closest('.hn-sec').querySelector('.hn-chips').hidden = true;
    $('row-top').innerHTML = '<p>Villas could not load. <a href="listings.html">See all villas</a></p>';
  }
})();
