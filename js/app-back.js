// Phone back button / back swipe in the admin app: one step at a time
// (photo → chat → inbox → home) instead of closing the app.
//
// What is open is always read from the page itself (layers()); this file only
// keeps one browser history entry per open layer. Going back closes the top
// layer, and closing something with its own ✕ takes its entry away again.
const appPhone = () => matchMedia('(max-width:900px)').matches;

// Open a chat or page by its hash (#wa=<id>, #wa, #morning).
function appGoHash(h) {
  if (!appPhone()) { location.hash = h; return; }
  history.replaceState(history.state, '', h);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

(function appBack() {
  const $ = q => document.querySelector(q), body = document.body;
  const inChat = () => body.classList.contains('wa-lock') && !!$('#wa-app.thread-open');

  // Bottom to top; each one knows how to close itself.
  function layers() {
    const l = [];
    if (curPage !== appHome) l.push(() => { showPage(appHome); window.scrollTo(0, 0); });
    if (body.classList.contains('crm-lock')) l.push(() => crmClose());
    if (inChat()) l.push(() => waCloseThread(true));
    if ($('#wa-detail.open')) l.push(() => waCloseDetails());
    if (typeof WA !== 'undefined' && WA.sel) l.push(() => waSelClear());
    if ($('#sidebar.open')) l.push(() => closeSidebar());
    document.querySelectorAll('.modal-bd.open').forEach(m => l.push(() => m.classList.remove('open')));
    // Browsers with CloseWatcher already close a <dialog> on back by themselves.
    if (!window.CloseWatcher) document.querySelectorAll('dialog[open]').forEach(d => l.push(() => d.close()));
    if ($('#wa-lightbox.on')) l.push(() => $('#wa-lightbox').classList.remove('on'));
    return l;
  }

  const depth = () => history.state?.d || 0;
  const clean = () => location.pathname + location.search;
  function url() {
    if (inChat() && WA.active) return clean() + '#wa=' + WA.active;
    const handled = typeof WA !== 'undefined' && WA.hashDone;
    return clean() + (handled && /^#wa(=|$)/.test(location.hash) ? '' : location.hash);
  }

  // Android skips history entries that were added without a tap since the last
  // back, so those wait for the next tap; until then a CloseWatcher takes the back.
  let tapped = false, going = 0, queued = false, watcher = null;
  const unwatch = () => { const w = watcher; watcher = null; w?.destroy(); };
  function watch() {
    if (watcher || !window.CloseWatcher) return;
    try {
      const w = watcher = new CloseWatcher();
      w.onclose = () => { if (watcher !== w) return; watcher = null; layers().pop()?.(); sync(); };
    } catch { watcher = null; }
  }

  function sync() {
    queued = false;
    if (going || !appPhone()) return;
    const want = layers().length, have = depth();
    if (want < have) {
      unwatch();
      going = setTimeout(() => { going = 0; sync(); }, 600);
      history.go(want - have);
    } else {
      const wait = want > have && !tapped, u = url();
      wait ? watch() : unwatch();
      if (want > have && !wait) {
        if (!have) history.replaceState({ d: 0 }, '', clean());
        for (let i = have + 1; i <= want; i++) history.pushState({ d: i }, '', u);
      } else if (u !== clean() + location.hash) history.replaceState(history.state, '', u);
    }
  }
  const later = () => { if (!queued) { queued = true; setTimeout(sync, 0); } };

  window.addEventListener('popstate', e => {
    if (going) { clearTimeout(going); going = 0; later(); return; }
    if (!appPhone()) return;
    tapped = false;
    const target = e.state?.d || 0;
    for (let open = layers(), n; open.length > target; open = n) {
      open.pop()();
      n = layers();
      if (n.length >= open.length + 1) break;
    }
    later();
  });
  for (const t of ['click', 'touchend', 'keydown']) window.addEventListener(t, e => { if (e.isTrusted && e.key !== 'Escape') { tapped = true; later(); } }, { capture: true, passive: true });

  document.addEventListener('DOMContentLoaded', () => {
    if (appPhone()) history.scrollRestoration = 'manual';
    new MutationObserver(later).observe(body, { subtree: true, attributes: true, attributeFilter: ['class', 'open'] });
    // After a reload the old entries are still there but nothing is open:
    // go to the bottom one, then open the chat again.
    const h = location.hash;
    if (appPhone() && depth() && h) window.addEventListener('popstate', () => setTimeout(() => appGoHash(h), 0), { once: true });
    later();
  });
})();
