// Villa cards: photos change on their own while the card is on screen (phones)
// or under the mouse (desktop). On the listings grid a swipe on the photo also
// changes it; in the home page row a swipe has to keep moving the row.
(function () {
  const MAX = 6, EVERY = 2800;
  const phone = () => window.innerWidth <= 700;
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  // No surprise data use or motion for people who asked for less of either.
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData;

  window.cardImgWidth = () => (phone() ? 480 : 800);
  // Attribute for .card-img-wrap; the first photo is the card's own <img>.
  window.cardPhotos = p => {
    const list = [...new Set([p.main_image, ...(Array.isArray(p.images) ? p.images : [])])].filter(u => typeof u === 'string' && u).slice(0, MAX);
    return list.length > 1 ? `data-photos="${encodeURIComponent(JSON.stringify(list))}"` : '';
  };

  const cards = new Map();   // wrap -> state
  const seen = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
    const s = cards.get(e.target); if (!s) return;
    const on = e.intersectionRatio >= .6;
    if (on && !s.on) s.next = Date.now() + 1200 + (s.n % 3) * 700;   // neighbours don't blink together
    s.on = on;
  }), { threshold: [0, .6] }) : null;

  function dots(s) { s.dots.forEach((d, i) => d.classList.toggle('on', i === s.i)); }

  function show(wrap, s, i) {
    if (s.busy) return;
    i = (i + s.list.length) % s.list.length;
    s.busy = true;
    const img = new Image();
    img.alt = ''; img.className = 'cp-next'; img.draggable = false;
    img.onload = () => {
      const old = [...wrap.querySelectorAll('img')];
      old[old.length - 1].after(img);
      s.i = i; s.next = Date.now() + EVERY; dots(s);
      setTimeout(() => { old.filter(o => o.classList.contains('cp-next')).forEach(o => o.remove()); s.busy = false; }, 750);
    };
    img.onerror = () => {   // a photo that won't load is dropped, not shown broken
      s.list.splice(i, 1); s.dots.pop()?.remove(); s.busy = false; s.next = Date.now() + 500;
      if (i < s.i) s.i--;
      dots(s);
      if (s.list.length < 2) cards.delete(wrap);
    };
    img.src = typeof cldUrl === 'function' ? cldUrl(s.list[i], cardImgWidth()) : s.list[i];
  }

  function wire(wrap) {
    if (wrap.classList.contains('cp-on')) return;
    let list; try { list = JSON.parse(decodeURIComponent(wrap.dataset.photos)); } catch { return; }
    wrap.classList.add('cp-on');
    const box = document.createElement('div');
    box.className = 'cp-dots'; box.setAttribute('aria-hidden', 'true');
    box.innerHTML = list.map((_, i) => `<i${i ? '' : ' class="on"'}></i>`).join('');
    wrap.appendChild(box);
    const s = { list, i: 0, on: false, hover: false, busy: false, next: 0, n: cards.size, dots: [...box.children] };
    cards.set(wrap, s);
    seen?.observe(wrap);
    const card = wrap.closest('.property-card') || wrap;
    if (fine) {
      card.addEventListener('mouseenter', () => { s.hover = true; s.next = Date.now() + 500; });
      card.addEventListener('mouseleave', () => { s.hover = false; });
    }
    if (wrap.closest('.swipe-wrap')) return;
    let x = null, y = 0, swiped = 0;
    wrap.addEventListener('touchstart', e => { x = e.touches.length === 1 ? e.touches[0].clientX : null; y = e.touches[0].clientY; }, { passive: true });
    wrap.addEventListener('touchend', e => {
      if (x === null) return;
      const dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y; x = null;
      if (Math.abs(dx) < 30 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      swiped = Date.now();
      show(wrap, s, s.i + (dx < 0 ? 1 : -1));
    }, { passive: true });
    card.addEventListener('click', e => { if (Date.now() - swiped < 400) e.preventDefault(); });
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
    cards.forEach((s, w) => { if (!s.busy && now >= s.next && (fine && !phone() ? s.hover : s.on)) show(w, s, s.i + 1); });
  }, 300);
})();
