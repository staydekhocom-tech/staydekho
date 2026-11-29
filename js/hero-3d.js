// ╔══════════════════════════════════════════════════════╗
// ║  Hero floating diyas — a purely decorative 3D layer.  ║
// ║  Lake Pichola's diya (lamp) festivals, reimagined as  ║
// ║  a slow drift of warm light across the hero photo.    ║
// ╚══════════════════════════════════════════════════════╝
//
// Design constraints, on purpose:
//  - Never blocks the hero photo. This script only starts AFTER window 'load',
//    so it can't compete with the LCP image for bandwidth or main-thread time.
//  - Never breaks anything if it fails. Three.js missing, WebGL unsupported,
//    canvas missing — every path just returns early. The hero already looks
//    complete without this; it's pure garnish, never load-bearing.
//  - Respects prefers-reduced-motion — skipped entirely for those viewers.
//  - Pauses when the tab is hidden or the hero scrolls off-screen, so it never
//    burns battery/CPU for a scene nobody's looking at.
(function () {
  function start() {
    const canvas = document.getElementById('hero-3d-canvas');
    if (!canvas) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (typeof THREE === 'undefined') return;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    } catch (e) { return; } // no WebGL — hero just stays as a plain photo, as before

    const hero = canvas.closest('.hero') || canvas.parentElement;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0, 10);

    // Fewer diyas on small screens — keeps this light on the phones most guests browse on.
    const COUNT = window.innerWidth < 480 ? 10 : (window.innerWidth < 900 ? 16 : 24);

    // A soft round glow texture, drawn once on a tiny offscreen canvas — far
    // cheaper than loading an image file for this.
    function glowTexture() {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0,   'rgba(255,200,110,1)');
      g.addColorStop(0.4, 'rgba(255,160,60,.8)');
      g.addColorStop(1,   'rgba(255,120,30,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(c);
    }

    const sprite = new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false });
    const diyas = [];
    for (let i = 0; i < COUNT; i++) {
      const m = sprite.clone();
      const s = new THREE.Sprite(m);
      const scale = 0.25 + Math.random() * 0.35;
      s.scale.set(scale, scale, 1);
      s.position.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 8 - 2, (Math.random() - 0.5) * 4);
      s.userData = {
        speed: 0.15 + Math.random() * 0.2,
        sway: Math.random() * Math.PI * 2,
        swaySpeed: 0.3 + Math.random() * 0.4,
        baseX: s.position.x,
        baseOpacity: 0.5 + Math.random() * 0.4,
      };
      scene.add(s);
      diyas.push(s);
    }

    let mouseX = 0, mouseY = 0;
    window.addEventListener('mousemove', (e) => {
      mouseX = (e.clientX / window.innerWidth - 0.5);
      mouseY = (e.clientY / window.innerHeight - 0.5);
    }, { passive: true });

    function resize() {
      const w = hero.clientWidth, h = hero.clientHeight;
      renderer.setSize(w, h, false);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    resize();
    window.addEventListener('resize', resize);

    // Only animate while the hero is actually on screen.
    let visible = true;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; }, { threshold: 0 }).observe(hero);
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden) visible = false; });

    const clock = new THREE.Clock();
    function tick() {
      requestAnimationFrame(tick);
      if (!visible || document.hidden) return;
      const t = clock.getElapsedTime();

      diyas.forEach((s) => {
        const d = s.userData;
        s.position.y += d.speed * 0.01;
        if (s.position.y > 5) s.position.y = -5; // loop back to the bottom
        s.position.x = d.baseX + Math.sin(t * d.swaySpeed + d.sway) * 0.4;
        s.material.opacity = d.baseOpacity * (0.75 + 0.25 * Math.sin(t * 1.5 + d.sway));
      });

      camera.position.x = mouseX * 0.6;
      camera.position.y = -mouseY * 0.4;
      camera.lookAt(0, 0, 0);

      renderer.render(scene, camera);
    }
    tick();
  }

  // Load Three.js itself only after the page is fully loaded and idle, so it
  // never takes bandwidth away from anything that actually matters for SEO
  // or the first paint.
  window.addEventListener('load', () => {
    const kickoff = () => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js';
      s.onload = start;
      document.body.appendChild(s);
    };
    if ('requestIdleCallback' in window) requestIdleCallback(kickoff, { timeout: 2000 });
    else setTimeout(kickoff, 800);
  });
})();
