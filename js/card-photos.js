// Villa cards: the photos play like a short reel while the card is on screen.
// Every photo slowly zooms or drifts and the next one fades in over it.
// On the listings grid a swipe on the photo also changes it; in the home page
// row a swipe has to keep moving the row.
(function () {
  const MAX = 7, FADE = 350, PACE = [1300, 1500];   // neighbours run at different speeds
  const phone = () => window.innerWidth <= 700;
  // No surprise data use or motion for people who asked for less of either.
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData;

  // [x%, y%, scale] from -> to. A photo at 1.12 has 6% spare on each side, so a
  // 5.1% drift never shows an edge.
  const MOVES = [
    [[0, 0, 1], [0, 0, 1.12]],
    [[-5.1, -1.3, 1.12], [5.1, 1.3, 1.12]],
    [[0, 0, 1.12], [0, 0, 1]],
    [[5.1, -1.3, 1.12], [-5.1, 1.3, 1.12]],
    [[0, 0, 1], [5.1, 2.55, 1.12]],
    [[-5.1, -2.55, 1.12], [0, 0, 1]],
  ];
  const css = ([x, y, k]) => ({ transform: `translate(${x}%, ${y}%) scale(${k})` });

  window.cardImgWidth = () => (phone() ? 480 : 800);
  // Best rooms first, one of each before a second of any; never the bathroom.
  const ORDER = ['pool', 'exterior', 'garden', 'living room', 'bedroom'];
  function pick(p) {
    const cats = {};
    (Array.isArray(p.categorized_images) ? p.categorized_images : []).forEach(c => { if (c?.url) cats[c.url] = String(c.cat || '').toLowerCase(); });
    const groups = new Map(ORDER.map(k => [k, []]));
    (Array.isArray(p.images) ? p.images : []).forEach(u => {
      const raw = cats[u] || '', c = /pool/.test(raw) ? 'pool' : /^(room \d+|bedroom.*)$/.test(raw) ? 'bedroom' : raw.trim();
      if (typeof u !== 'string' || !u || u === p.main_image || /bath|toilet|washroom/.test(c)) return;
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(u);
    });
    const list = p.main_image ? [p.main_image] : [], rows = [...groups.values()];
    for (let i = 0; rows.some(r => r.length > i); i++) rows.forEach(r => { if (r[i]) list.push(r[i]); });
    return [...new Set(list)].slice(0, MAX);
  }
  // Attribute for .card-img-wrap; the first photo is the card's own <img>.
  window.cardPhotos = p => {
    const list = pick(p);
    return list.length > 1 ? `data-photos="${encodeURIComponent(JSON.stringify(list))}"` : '';
  };

  const cards = new Map();   // wrap -> state
  const seen = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
    const s = cards.get(e.target); if (!s) return;
    const on = e.intersectionRatio >= .5;
    if (on && !s.on) {
      s.next = Date.now() + 500 + (s.n % 3) * 350;
      if (!still) { load(s, s.i + 1); if (!s.moved) move(s, [...e.target.querySelectorAll('img')].pop(), s.next - Date.now()); }
    }
    s.on = on;
  }), { threshold: [0, .5] }) : null;

  function move(s, img, wait = s.pace) {
    if (still || !img?.animate) return;
    const [a, b] = MOVES[(s.n * 2 + s.step++) % MOVES.length];
    img.animate([css(a), css(b)], { duration: wait + FADE, fill: 'both', easing: 'linear' });
    s.moved = true;
  }

  const at = (s, i) => (i + s.list.length) % s.list.length;
  // Resolves to a decoded photo, so it never appears half drawn.
  function load(s, i) {
    const url = s.list[at(s, i)];
    if (s.got.has(url)) return s.got.get(url);
    const img = new Image();
    img.src = typeof cldUrl === 'function' ? cldUrl(url, cardImgWidth()) : url;
    const p = img.decode().then(() => img.src, () => null);
    s.got.set(url, p);
    return p;
  }

  async function show(wrap, s, i, hold) {
    const turn = ++s.turn, url = s.list[at(s, i)];
    s.busy = true;
    const src = await load(s, i);
    if (turn !== s.turn) return;   // a swipe came in meanwhile
    if (!src) {                    // a photo that won't load is dropped, not shown broken
      const cur = s.list[s.i];
      s.list = s.list.filter(u => u !== url); s.i = Math.max(0, s.list.indexOf(cur)); s.busy = false;
      if (s.list.length < 2) cards.delete(wrap);
      return;
    }
    const old = [...wrap.querySelectorAll('img')];
    const img = document.createElement('img');
    img.alt = ''; img.className = 'cp-next'; img.draggable = false; img.src = src;
    old[old.length - 1].after(img);
    if (!still && img.animate) img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE, easing: 'linear' });
    move(s, img, hold || s.pace);
    s.i = at(s, s.list.indexOf(url)); s.next = Date.now() + (hold || s.pace); s.busy = false;
    setTimeout(() => old.forEach(o => { if (o.classList.contains('cp-next')) o.remove(); }), FADE + 50);
    if (!still) load(s, s.i + 1);
  }

  function wire(wrap) {
    if (wrap.classList.contains('cp-on')) return;
    let list; try { list = JSON.parse(decodeURIComponent(wrap.dataset.photos)); } catch { return; }
    wrap.classList.add('cp-on');
    const n = cards.size;
    const s = { list, i: 0, n, pace: PACE[n % PACE.length], step: 0, turn: 0, on: false, busy: false, moved: false, next: 0, got: new Map() };
    cards.set(wrap, s);
    seen?.observe(wrap);
    if (wrap.closest('.swipe-wrap')) return;
    let x = null, y = 0, swiped = 0;
    wrap.addEventListener('touchstart', e => { x = e.touches.length === 1 ? e.touches[0].clientX : null; y = e.touches[0].clientY; }, { passive: true });
    wrap.addEventListener('touchend', e => {
      if (x === null) return;
      const dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y; x = null;
      if (Math.abs(dx) < 30 || Math.abs(dx) < Math.abs(dy) * 1.3 || s.list.length < 2) return;
      swiped = Date.now();
      show(wrap, s, s.i + (dx < 0 ? 1 : -1), 4000);   // they picked this one, let them look
    }, { passive: true });
    (wrap.closest('.property-card') || wrap).addEventListener('click', e => { if (Date.now() - swiped < 400) e.preventDefault(); });
  }

  const scan = () => {
    for (const w of cards.keys()) if (!w.isConnected) { seen?.unobserve(w); cards.delete(w); }
    document.querySelectorAll('.card-img-wrap[data-photos]').forEach(wire);
  };
  scan();
  document.querySelectorAll('.properties-grid').forEach(g => new MutationObserver(scan).observe(g, { childList: true }));

  if (!still) setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    cards.forEach((s, w) => { if (s.on && !s.busy && now >= s.next) show(w, s, s.i + 1); });
  }, 60);
})();
