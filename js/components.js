const _cEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/* ── StayDekho shared components ────────────────────── */

const LOGO_SVG = `
  <svg viewBox="0 0 26 26" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle class="lens" cx="10" cy="10" r="8.2" stroke="currentColor" stroke-width="2.6"/>
    <line class="handle" x1="16.2" y1="16.2" x2="24" y2="24" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>
  </svg>`;

/* House/roof icon — chimney LEFT, peaked roof above "y" only */
const HOUSE_SVG = `
  <svg viewBox="0 0 34 22" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="5" y="0" width="5" height="8" rx="1" fill="currentColor"/>
    <polyline points="0,21 17,5 34,21" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

const LOGO_HTML = `
  <a href="index.html" class="nav-logo">
    <span class="logo-wordmark">
      <span class="logo-stay" style="position:relative;display:inline-block">Stay<span style="position:absolute;top:-4px;left:80%;transform:translateX(-50%) scaleX(-1);width:20px;height:13px;line-height:0;display:block;color:inherit">${HOUSE_SVG}</span></span><span class="logo-dekh">Dekh</span>
      <span class="logo-o" style="position:relative;top:4px;display:inline-block">${LOGO_SVG}</span>
    </span>
  </a>`;

function buildNav() {
  const user = getUser ? getUser() : null;
  const loggedIn = !!(localStorage.getItem('sd_token'));
  const page = location.pathname.split('/').pop() || 'index.html';

  const links = [
    { href: 'index.html',    label: 'Home' },
    { href: 'listings.html', label: 'Explore' },
    { href: 'about.html',    label: 'About' },
  ];

  const navLinksHTML = links.map(l =>
    `<li><a href="${l.href}" class="${page === l.href ? 'active' : ''}">${l.label}</a></li>`
  ).join('');

  let authHTML;
  if (loggedIn && user) {
    const isAdminUser = user.role === 'admin';
    authHTML = `
      <div style="display:flex;align-items:center;gap:8px">
        <a href="${isAdminUser ? 'admin.html' : 'guest-dashboard.html'}" class="nav-login">
          ${isAdminUser ? 'Admin' : _cEsc((user.name || 'Account').split(' ')[0])}
        </a>
        <button onclick="(window.api||{logout:()=>{localStorage.removeItem('sd_token');localStorage.removeItem('sd_user');location.href='login.html'}}).logout()"
          class="nav-login" style="cursor:pointer">Logout</button>
      </div>`;
  } else {
    authHTML = `<a href="login.html" class="nav-login">Login</a>`;
  }

  // Mobile drawer links
  const drawerLinksHTML = links.map(l =>
    `<a href="${l.href}" class="${page === l.href ? 'active' : ''}">${l.label}</a>`
  ).join('');
  const drawerAuthHTML = loggedIn && user
    ? `<a href="${(user && user.role === 'admin') ? 'admin.html' : 'guest-dashboard.html'}" style="color:#f08080">${_cEsc((user.name||'Account').split(' ')[0])}</a>
       <a href="#" onclick="doLogout();return false" style="color:rgba(255,255,255,.5);font-size:1rem">Logout</a>`
    : `<a href="login.html">Login</a>`;

  return `
    <nav id="navbar" class="nav-top">
      <div class="nav-inner">
        ${LOGO_HTML}
        <ul class="nav-links">${navLinksHTML}</ul>
        <div class="nav-auth-desktop">${authHTML}</div>
        <button class="nav-hamburger" id="nav-hamburger" aria-label="Menu" onclick="document.getElementById('mobile-nav-drawer').classList.add('open')">
          <span></span><span></span><span></span>
        </button>
      </div>
    </nav>
    <div class="mobile-nav-drawer" id="mobile-nav-drawer" style="display:none">
      <button class="mobile-nav-close" onclick="document.getElementById('mobile-nav-drawer').classList.remove('open')" aria-label="Close">✕</button>
      ${drawerLinksHTML}
      ${drawerAuthHTML}
    </div>`;
}

function buildFooter() {
  return `
    <footer>
      <div class="container">
        <div class="footer-grid">
          <div class="footer-brand">
            <a href="index.html" class="nav-logo" style="text-decoration:none;color:#fff">
              <span class="logo-wordmark" style="color:#fff">
                <span class="logo-stay">Stay</span><span class="logo-dekh">Dekh</span>
                <span class="logo-o">${LOGO_SVG}</span>
              </span>
            </a>
            <p>Premium, directly managed group stays across India. Founded in Udaipur with a belief that every group deserves a beautiful, hassle-free stay.</p>
          </div>
          <div class="footer-col">
            <h3>Discover</h3>
            <ul>
              <li><a href="listings.html">All Stays</a></li>
              <li><a href="listings.html">Pool Villas</a></li>
              <li><a href="listings.html">Heritage Stays</a></li>
              <li><a href="listings.html">Group Homes</a></li>
            </ul>
          </div>
          <div class="footer-col">
            <h3>Company</h3>
            <ul>
              <li><a href="about.html">About Us</a></li>
              <li><a href="travel-guide.html">Travel Guide</a></li>
              <li><a href="careers.html">Careers</a></li>
            </ul>
          </div>
          <div class="footer-col">
            <h3>Support</h3>
            <ul>
              <li><a href="contact.html">Contact Us</a></li>
              <li><a href="help.html">Help Center</a></li>
              <li><a href="cancellation.html">Cancellation Policy</a></li>
              <li><a href="safety.html">Safety</a></li>
            </ul>
          </div>
        </div>
        <div class="footer-bottom">
          <p>© 2026 StayDekho. All rights reserved. Made with love in Udaipur.</p>
          <div class="footer-social">
            <a href="${(window.SD && window.SD.social && window.SD.social.instagram) || 'https://www.instagram.com/stay_dekho/'}" target="_blank" rel="noopener" aria-label="Instagram">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg>
            </a>
            <a href="${(window.SD && window.SD.social && window.SD.social.twitter) || 'https://twitter.com/staydekho'}" target="_blank" rel="noopener" aria-label="Twitter">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 3a10.9 10.9 0 0 1-3.14 1.53 4.48 4.48 0 0 0-7.86 3v1A10.66 10.66 0 0 1 3 4s-4 9 5 13a11.64 11.64 0 0 1-7 2c9 5 20 0 20-11.5a4.5 4.5 0 0 0-.08-.83A7.72 7.72 0 0 0 23 3z"/></svg>
            </a>
            <a href="${(window.SD && window.SD.whatsapp_link) || 'https://wa.me/918769905983'}" target="_blank" rel="noopener" aria-label="WhatsApp">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
            </a>
          </div>
        </div>
      </div>
    </footer>`;
}

// ── Floating Call + WhatsApp CTA ─────────────────────
function injectFloatingCTA() {
  if (document.getElementById('sd-float-cta')) return;
  const cfg = window.SD || {};
  const phone    = cfg.phone_tel     || 'tel:';
  const wa       = cfg.whatsapp_link || '#';

  // Inject CSS
  const style = document.createElement('style');
  style.textContent = `
    #sd-float-cta {
      position: fixed; bottom: 90px; right: 20px;
      display: flex; flex-direction: column; gap: 12px; z-index: 9998;
    }
    .sd-fab {
      display: flex; align-items: center; justify-content: flex-end;
      gap: 0; border-radius: 50px; color: #fff; text-decoration: none;
      box-shadow: 0 4px 18px rgba(0,0,0,.22);
      transition: all .3s cubic-bezier(.4,0,.2,1);
      overflow: hidden; width: 52px; height: 52px; padding: 0 14px;
      font-family: Inter, sans-serif; font-size: 13px; font-weight: 700;
    }
    .sd-fab svg { flex-shrink: 0; }
    .sd-fab-label {
      max-width: 0; overflow: hidden; white-space: nowrap;
      opacity: 0; transition: max-width .3s ease, opacity .25s ease, margin .3s ease;
      margin-left: 0;
    }
    .sd-fab:hover { width: auto; padding: 0 18px 0 14px; gap: 8px; }
    .sd-fab:hover .sd-fab-label { max-width: 120px; opacity: 1; margin-left: 0; }
    .sd-fab-wa   { background: #25D366; }
    .sd-fab-call { background: #8B1717; }
    @media (max-width: 600px) {
      #sd-float-cta { bottom: 80px; right: 16px; }
      .sd-fab { width: 46px; height: 46px; }
    }

    /* Attention pulse on the WhatsApp button — a ring expanding out of it.
       Drawn on a pseudo-element so the button itself never changes. */
    .sd-fab-wa::after {
      content: ''; position: absolute; inset: 0; border-radius: 50px;
      border: 2px solid #25D366; opacity: 0; pointer-events: none;
      animation: sdRipple 9s ease-out infinite;
    }
    .sd-fab-wa { position: relative; }
    @keyframes sdRipple {
      0%, 88%  { transform: scale(1);   opacity: 0; }
      90%      { transform: scale(1);   opacity: .7; }
      100%     { transform: scale(1.7); opacity: 0; }
    }

    @media (prefers-reduced-motion: reduce) {
      .sd-fab-wa::after { animation: none; }
    }
  `;
  document.head.appendChild(style);

  // Inject buttons
  const wrap = document.createElement('div');
  wrap.id = 'sd-float-cta';
  wrap.innerHTML = `
    <a href="${wa}" target="_blank" rel="noopener" class="sd-fab sd-fab-wa" aria-label="WhatsApp">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.127.558 4.126 1.533 5.861L.057 23.428a.75.75 0 0 0 .916.916l5.567-1.476A11.943 11.943 0 0 0 12 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.75a9.707 9.707 0 0 1-4.953-1.357l-.355-.21-3.676.974.986-3.589-.231-.369A9.712 9.712 0 0 1 2.25 12C2.25 6.615 6.615 2.25 12 2.25S21.75 6.615 21.75 12 17.385 21.75 12 21.75z"/>
      </svg>
      <span class="sd-fab-label">WhatsApp</span>
    </a>
    <a href="${phone}" class="sd-fab sd-fab-call" aria-label="Call Us">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.27h3a2 2 0 0 1 2 1.72c.127.96.362 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.907.339 1.85.574 2.81.7A2 2 0 0 1 22 16.92z"/>
      </svg>
      <span class="sd-fab-label">Call Us</span>
    </a>
  `;
  document.body.appendChild(wrap);

  // Mobile only: lift these buttons clear of whatever bottom search card a
  // page has (home's .hero-search-wrap, listings' .search-card) while that
  // card is actually on screen, so they never sit on top of its fields or
  // button — and drop back to the normal, thumb-reachable spot the instant
  // it scrolls out of view. The clearance is computed from the card's own
  // live position, not a hardcoded number, so it works regardless of how
  // tall any given page's card is.
  const searchCard = document.querySelector('.hero-search-wrap, .search-card');
  if (searchCard) {
    const mq = window.matchMedia('(max-width: 700px)');
    let ticking = false;
    const apply = () => {
      ticking = false;
      if (!mq.matches) { wrap.style.removeProperty('bottom'); return; }
      const r = searchCard.getBoundingClientRect();
      if (r.top < window.innerHeight && r.bottom > 0) {
        // !important so this always wins regardless of event ordering —
        // a plain inline value was observed losing out to the stylesheet's
        // default bottom:80px on some re-layouts.
        wrap.style.setProperty('bottom', Math.max(80, window.innerHeight - r.top + 12) + 'px', 'important');
      } else {
        wrap.style.removeProperty('bottom');
      }
    };
    const requestApply = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(apply);
    };
    window.addEventListener('scroll', requestApply, { passive: true });
    window.addEventListener('resize', requestApply, { passive: true });
    window.addEventListener('load', requestApply);
    requestApply();
  }
}

// ── Inject nav + footer ───────────────────────────────
(function inject() {
  const navEl = document.getElementById('nav-placeholder');
  if (navEl) navEl.outerHTML = buildNav();

  const footerEl = document.getElementById('footer-placeholder');
  if (footerEl) footerEl.outerHTML = buildFooter();

  injectFloatingCTA();

  // Navbar scroll behavior
  const navbar = document.getElementById('navbar');
  if (navbar) {
    function updateNav() {
      const scrolled = window.scrollY > 60;
      navbar.classList.toggle('nav-scrolled', scrolled);
      navbar.classList.toggle('nav-top', !scrolled);
    }
    window.addEventListener('scroll', updateNav, { passive: true });
    updateNav();
  }

  // ── Scroll reveal animations ─────────────────────────────────────────
  // These classes start at opacity:0, so anything tagged MUST eventually get
  // .visible or the content is lost. Two safeguards below make that certain:
  // a generous rootMargin (fires before the element reaches the viewport) and
  // sdRevealAll(), a timer that force-reveals whatever is still hidden.
  const SD_ANIMATED = '.reveal, .reveal-left, .stagger, .slide-l, .slide-r, .roll-up';

  function sdShow(el) {
    el.classList.add('visible');
    el.querySelectorAll(':scope > *').forEach((c, i) => {
      setTimeout(() => c.classList.add('visible'), i * 70);
    });
  }

  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        sdShow(e.target);
        io.unobserve(e.target);
      }
    });
  }, { threshold: 0, rootMargin: '120px 0px 120px 0px' });

  // Safety net: nothing stays invisible, whatever the observer does or doesn't do.
  function sdRevealAll() {
    document.querySelectorAll(SD_ANIMATED).forEach(el => {
      if (!el.classList.contains('visible')) sdShow(el);
    });
  }
  setTimeout(sdRevealAll, 2500);
  window.addEventListener('load', () => setTimeout(sdRevealAll, 1200));

  // ── Sliding + rolling scroll animations (auto-applied) ──
  // Section headers alternate slide-left/slide-right; cards roll up with stagger.
  // Loading skeletons are skipped — hiding a placeholder defeats its purpose.
  const SD_SKIP = '.prop-skel, .skel-card, .skel-block, .sk, .swipe-hint';

  function sdAutoAnimate() {
    // Plain .reveal/.reveal-left/.stagger elements — re-run on every call (not just
    // once at load) so content injected later (e.g. property.html's async-filled
    // #property-content) gets observed too, not just whatever was in the DOM at init.
    document.querySelectorAll('.reveal, .reveal-left, .stagger').forEach(el => io.observe(el));

    document.querySelectorAll('.section .section-header, .section-sm .section-header').forEach((el, i) => {
      if (el.classList.contains('slide-l') || el.classList.contains('slide-r')) return;
      el.classList.remove('reveal');
      el.classList.add(i % 2 === 0 ? 'slide-l' : 'slide-r');
      io.observe(el);
    });
    document.querySelectorAll(
      '.properties-grid > *, .review-grid-new > *, .stay-types-grid > *, .why-grid > *, .reel-grid > *, .ppv-grid > *, .tg-grid > *, .tg-places-grid > *'
    ).forEach((c, i) => {
      if (c.classList.contains('roll-up') || c.matches(SD_SKIP)) return;
      c.classList.add('roll-up');
      c.style.transitionDelay = (i % 6) * 80 + 'ms';
      io.observe(c);
    });
  }
  sdAutoAnimate();

  // Re-tag when dynamic content (properties/reviews) loads in, then re-arm the
  // safety net so freshly injected cards can't get stuck hidden either.
  const sdMo = new MutationObserver(() => { sdAutoAnimate(); setTimeout(sdRevealAll, 2500); });
  document.querySelectorAll(
    '.properties-grid, .review-grid-new, .stay-types-grid, .why-grid, .swipe-wrap, #property-content'
  ).forEach(g => {
    sdMo.observe(g, { childList: true });
  });

  // Auto-close mobile drawer when window is resized to desktop width
  window.addEventListener('resize', () => {
    if (window.innerWidth > 768) {
      const drawer = document.getElementById('mobile-nav-drawer');
      if (drawer) drawer.classList.remove('open');
    }
  }, { passive: true });

  // Make body visible (some pages hide it on load)
  document.body.classList.add('loaded');
  document.body.style.opacity = '1';
})();

// ── Scroll progress bar ────────────────────────────────
// A thin bar under the navbar that fills as you scroll down the page.
// Pure CSS width update on scroll — can't break anything it doesn't touch.
(function () {
  const bar = document.createElement('div');
  bar.id = 'sd-scroll-progress';
  const style = document.createElement('style');
  style.textContent = `
    #sd-scroll-progress {
      position: fixed; top: 0; left: 0; height: 3px; width: 0%;
      background: var(--red, #8B1717); z-index: 10000;
      transition: width .1s linear;
    }
    @media (prefers-reduced-motion: reduce) { #sd-scroll-progress { transition: none; } }
  `;
  document.head.appendChild(style);
  document.body.appendChild(bar);

  function update() {
    const h = document.documentElement;
    const scrolled = h.scrollTop;
    const max = h.scrollHeight - h.clientHeight;
    bar.style.width = max > 0 ? Math.min(100, (scrolled / max) * 100) + '%' : '0%';
  }
  window.addEventListener('scroll', update, { passive: true });
  update();
})();

// ── "Come back" tab title nudge ────────────────────────
// When a visitor tabs away mid-browse, the title gently invites them back
// instead of just sitting there unread. Restores the real title the instant
// they return — never shown to anyone who doesn't switch away first.
(function () {
  if (document.title.startsWith('👋')) return;
  const original = document.title;
  let timer = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      timer = setTimeout(() => { document.title = '👋 Your stay is waiting…'; }, 4000);
    } else {
      clearTimeout(timer);
      document.title = original;
    }
  });
})();

// ── Subtle 3D tilt on property cards (desktop/mouse only) ──
// Card tilts a few degrees toward the cursor, like it's a physical object
// catching the light. Skipped entirely on touch devices (no hover there
// anyway) and for reduced-motion users.
(function () {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (!window.matchMedia('(pointer: fine)').matches) return;

  const MAX_TILT = 6; // degrees
  function wire(card) {
    if (card.dataset.sdTilt) return;
    card.dataset.sdTilt = '1';
    card.style.transformStyle = 'preserve-3d';
    // Override the card's own (slower) CSS transition only while actively
    // tilting, so it tracks the cursor snappily instead of lagging behind —
    // then hand control back to the CSS transition for a smooth reset.
    card.addEventListener('mousemove', (e) => {
      card.style.transition = 'transform .08s linear';
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width;  // 0..1
      const py = (e.clientY - r.top) / r.height;
      const rotX = (0.5 - py) * MAX_TILT;
      const rotY = (px - 0.5) * MAX_TILT;
      card.style.transform = `perspective(800px) rotateX(${rotX}deg) rotateY(${rotY}deg) translateY(-6px)`;
    });
    card.addEventListener('mouseleave', () => {
      card.style.transition = '';
      card.style.transform = '';
    });
  }
  document.querySelectorAll('.property-card').forEach(wire);
  // Reuse the same containers the reveal-animation observer already watches —
  // every property-card grid on the site lives inside one of these — rather
  // than a page-wide subtree observer, which would fire on every unrelated
  // DOM change (toasts, calendar re-renders, etc.) just to catch this.
  const tiltMo = new MutationObserver(() => document.querySelectorAll('.property-card').forEach(wire));
  document.querySelectorAll('.properties-grid, .swipe-wrap').forEach(g => {
    tiltMo.observe(g, { childList: true });
  });
})();

// ── Confetti burst — for genuine "something good just happened" moments
// (booking confirmed, review submitted). Pure CSS, no library, removes
// itself after ~2.5s. No-ops under reduced-motion — it's celebration, not
// information, so there's nothing lost by skipping it for those viewers.
function sdConfetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#8B1717', '#f2b544', '#2e8b57', '#2b6cb0', '#fff'];
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:100000;overflow:hidden';
  for (let i = 0; i < 60; i++) {
    const p = document.createElement('span');
    const size = 6 + Math.random() * 6;
    p.style.cssText = `
      position:absolute; top:-5%; left:${Math.random()*100}%;
      width:${size}px; height:${size*0.4}px; background:${colors[i % colors.length]};
      opacity:${0.8 + Math.random()*0.2}; border-radius:2px;
      transform:rotate(${Math.random()*360}deg);
      animation:sdConfettiFall ${2 + Math.random()*1.2}s cubic-bezier(.25,.46,.45,.94) ${Math.random()*0.3}s forwards;
    `;
    wrap.appendChild(p);
  }
  if (!document.getElementById('sd-confetti-kf')) {
    const kf = document.createElement('style');
    kf.id = 'sd-confetti-kf';
    kf.textContent = `@keyframes sdConfettiFall {
      to { top: 105%; transform: rotate(600deg); opacity: 0; }
    }`;
    document.head.appendChild(kf);
  }
  document.body.appendChild(wrap);
  setTimeout(() => wrap.remove(), 3600);
}
window.sdConfetti = sdConfetti;

// ── Shared logout helper ──────────────────────────────
function doLogout() {
  localStorage.removeItem('sd_token');
  localStorage.removeItem('sd_user');
  window.location.href = 'login.html';
}
window.doLogout = doLogout;
