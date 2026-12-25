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

  let all = [];
  const price = p => Number(p.today_price || p.price);
  const cap = p => Number(p.max_guests || p.guests) || 0;
  const has = (p, t) => (p.property_types || []).includes(t);
  const pool = p => has(p, 'pool') && (p.amenities || []).some(a => /pool/i.test(a));
  const ownPool = p => pool(p) && /private[^|]*pool/i.test([p.title, ...(p.amenities || [])].join(' | '));
  const ownPhoto = p => /res\.cloudinary\.com/.test(p.main_image || '');
  const name = p => String(p.title || p.name).split('|')[0].replace(/\s+by staydekho\s*$/i, '').trim();

  function card(p) {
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
  // Each villa shows once on the page, in this one row; the end card leads to the full list.
  const more = n => `<a class="hn-more" href="listings.html"><b>${n}</b><span>villas in all</span><i>See all →</i></a>`;
  const fill = (id, list) => { const el = $(id); el.innerHTML = list.map(card).join('') + (list.length ? more(all.length) : '<p class="hn-none">No villa fits this filter yet. <a href="listings.html">See all villas</a></p>'); };

  const FILTERS = { all: () => true, pool, big: p => cap(p) >= 10, party: p => has(p, 'party'), small: p => price(p) < 7000 };
  document.querySelectorAll('.hn-chip').forEach(b => b.onclick = () => {
    document.querySelectorAll('.hn-chip').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    fill('row-top', all.filter(FILTERS[b.dataset.f])); $('row-top').scrollLeft = 0;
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

  // ── Where we are: live cities come from the villas, the rest from the admin list ──
  const city = l => String(l || '').split(',')[0].trim();
  function places(props, listed) {
    const live = [...new Set(props.map(p => city(p.location)).filter(Boolean))];
    const isLive = c => live.some(l => l.toLowerCase().includes(c.toLowerCase()) || c.toLowerCase().includes(l.toLowerCase()));
    $('dest-live').innerHTML = live.map(c => `<a class="hn-city on" href="listings.html?q=${encodeURIComponent(c)}">${esc(c)}</a>`).join('');
    const soon = listed.filter(c => c && !isLive(c));
    $('dest-soon').innerHTML = [...soon, ...soon].map((c, i) => `<span class="hn-city"${i >= soon.length ? ' aria-hidden="true"' : ''}>${esc(c)}</span>`).join('');
  }
  const listedCities = get('/site-settings').then(r => {
    let d = r.settings?.marquee_destinations; if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = null; } }
    return Array.isArray(d) && d.length ? d : (window.SD?.destinations || []);
  }).catch(() => window.SD?.destinations || []);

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
    all.sort((a, b) => ownPhoto(b) - ownPhoto(a) || pool(b) - pool(a));   // real photos first, then pools
    fill('row-top', all);
    // Chips that would show nothing are hidden rather than left empty.
    document.querySelectorAll('.hn-chip').forEach(b => { b.hidden = !all.some(FILTERS[b.dataset.f]); });
    $('n-villas').textContent = all.length;
    $('n-host').textContent = all.length + '+';
    $('n-guests').textContent = Math.max(...all.map(cap));
    $('n-from').textContent = inr(Math.min(...all.map(price)));
    const used = new Set();
    document.querySelectorAll('.hn-mood').forEach(m => {
      const p = all.find(x => ownPhoto(x) && (m.dataset.type === 'pool' ? pool(x) : has(x, m.dataset.type)) && !used.has(x._id));
      if (p) { used.add(p._id); m.insertAdjacentHTML('afterbegin', `<img src="${esc(cldUrl(p.main_image, 480))}" alt="" loading="lazy"/>`); }
    });
    places(all, await listedCities);
    const demo = all.find(p => pool(p) && ownPhoto(p));
    if (demo) $('chat-villa').innerHTML = `<img src="${esc(cldUrl(demo.main_image, 480))}" alt=""/>${esc(name(demo))}<br/><b>${inr(price(demo))} / night</b>`;
    fit();
  } catch {
    document.querySelectorAll('.hn-skel').forEach(s => s.remove());
    $('row-top').innerHTML = '<p>Villas could not load. <a href="listings.html">See all villas</a></p>';
  }
})();
