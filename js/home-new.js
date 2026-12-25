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
  const name = p => String(p.title || p.name).split('|')[0].replace(/\s+by staydekho\s*$/i, '').trim();

  // The Kanhaiya listings share a building and a cover photo, so each one shows its own photos here
  const SHOTS = {
    'kanhaiya-homestay-4bhk-entire-ground-floor-udaipur': ['rahwbm3wjeskdq2d0mgz', 'vsirguecs4dqylyq0ckh', 'opgn27rj9f28lk3yozfj', 'uyjvg2tdewoybnifspej'],
    'kanhaiya-homestay-4bhk-first-floor-suite-udaipur': ['fcfiggzpkkc4xforyna3', 'haunvlsu0k0fgcien9ey', 'xgoaegchzjpy2dxfstnk', 's05dv7ryhnceqm5kmkvn'],
    'kanhaiya-homestay-8bhk-entire-villa-udaipur': ['avbml161wrwyjhbykaiv', 'dztftykzsoa7z6iiu2lt', 'a587g4w3mzpv1mljahbh', 'uoqkdntsrw1kmawgyqib'],
  };
  function shots(p) {
    const list = (SHOTS[p.slug] || []).map(id => (p.images || []).find(u => String(u).includes(id))).filter(Boolean);
    return list.length > 1 ? { ...p, main_image: list[0], images: list } : p;
  }
  function card(q) {
    const p = shots(q);
    const tag = ownPool(p) ? 'Private pool' : pool(p) ? 'Pool' : cap(p) >= 12 ? 'Big group' : '';
    return `<a class="property-card" href="${p.slug ? (local ? 'https://www.staydekho.com' : '') + '/villas/' + esc(p.slug) : 'property.html?id=' + esc(p.id || p._id)}">
      <div class="card-img-wrap" ${cardPhotos(p)}><img src="${esc(cldUrl(p.main_image, cardImgWidth()))}" alt="${esc(name(p))}" loading="lazy"/>${tag ? `<span class="hn-tag">${tag}</span>` : ''}</div>
      <div class="card-body">
        <div class="card-title" title="${esc(p.title)}">${esc(name(p))}</div>
        <div class="card-location">${PIN} ${esc(p.location)}</div>
        <div class="card-meta"><span>${BED} ${p.beds}<b> Bed${p.beds == 1 ? '' : 's'}</b></span><span>${USR} <b>Up to </b>${cap(p)}</span><span>${BATH} ${p.baths}<b> Bath${p.baths == 1 ? '' : 's'}</b></span></div>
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
    first.forEach(c => { const k = c.cloneNode(true); k.setAttribute('aria-hidden', 'true'); k.tabIndex = -1; el.append(k); });
    el.classList.add('gliding');
    l.w = () => el.children[first.length].offsetLeft - el.children[0].offsetLeft;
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
      if (l.x >= w) { l.x -= w; el.scrollLeft = l.x; }
      if (l.over || l.tab || now < l.hold) return;
      l.x += dt * (innerWidth <= 700 ? .024 : .032);
      el.scrollLeft = l.x;
    });
    requestAnimationFrame(step);
  });

  const FILTERS = { all: () => true, pool, big: p => cap(p) >= 10, party: p => has(p, 'party'), small: p => price(p) < 7000 };
  document.querySelectorAll('.hn-chip').forEach(b => b.onclick = () => {
    document.querySelectorAll('.hn-chip').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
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

  const pill = () => { const on = scrollY > 330 && innerWidth <= 700; $('pill').classList.toggle('on', on); document.body.classList.toggle('pill', on); };
  addEventListener('scroll', pill, { passive: true }); pill();

  // ── The sample chat: a different villa each visit, always for a weekend that is still to come ──
  function chat() {
    const able = all.filter(p => ownPhoto(p) && cap(p) >= 4); if (!able.length) return;
    const p = able[Math.floor(Math.random() * able.length)], n = Math.min(10, cap(p)), d = new Date();
    d.setDate(d.getDate() + 7 + (12 - d.getDay()) % 7);   // a Friday, one to two weeks away
    const say = x => x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), end = new Date(d); end.setDate(d.getDate() + 2);
    const net = price(p) * 2, total = net + Math.round(net * (price(p) > 7500 ? .18 : .05));   // same GST slab as services/stayQuote.js
    $('chat-ask').textContent = `Hi StayDekho! ${say(d)} to ${say(end)}, ${n} people. ${pool(p) ? 'Pool chahiye 🙂' : 'Kya free hai? 🙂'}`;
    $('chat-villa').innerHTML = `<img src="${esc(cldUrl(p.main_image, 480))}" alt=""/>${esc(name(p))}<br/><b>${inr(total)}</b> for 2 nights, GST included`;
    const box = $('chat'), msgs = [...box.querySelectorAll('.hn-msg')];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
    box.classList.add('live');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    new IntersectionObserver(async (es, io) => {
      if (!es.some(e => e.isIntersecting)) return; io.disconnect();
      for (const m of msgs) {
        if (!m.classList.contains('me')) { m.classList.add('typing'); await wait(900); m.classList.remove('typing'); }
        m.classList.add('in'); await wait(m.id === 'chat-villa' ? 1200 : 700);
      }
    }, { threshold: .35 }).observe(box);
  }

  // ── Data ──
  get('/reviews/featured').then(({ reviews = [] }) => {
    $('row-rev').innerHTML = reviews.filter(r => r.text).map(r => `<article class="hn-rev">
      ${r.image_url ? `<figure><img src="${esc(cldUrl(r.image_url, 480))}" alt="" loading="lazy"/><figcaption>${esc(r.property_name || 'StayDekho')}</figcaption></figure>` : ''}
      <div class="hn-who"><i>${esc((r.user_name || r.guest_name || 'G')[0].toUpperCase())}</i>${esc(r.user_name || r.guest_name || 'Guest')}</div>
      <div class="hn-stars" aria-label="${Number(r.rating) || 5} out of 5">${'★'.repeat(Number(r.rating) || 5)}</div>
      <p>${esc(r.text)}</p></article>`).join('');
    $('sec-rev').hidden = !reviews.length;
  }).catch(() => { $('sec-rev').hidden = true; });

  try {
    all = ((await get('/properties')).properties || []).filter(p => p.main_image);
    all.sort((a, b) => ownPhoto(b) - ownPhoto(a) || (cap(b) > 3) - (cap(a) > 3) || pool(b) - pool(a));   // real photos first, group stays, then pools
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
    document.querySelectorAll('.hn-skel').forEach(s => s.remove());
    $('row-top').innerHTML = '<p>Villas could not load. <a href="listings.html">See all villas</a></p>';
  }
})();
