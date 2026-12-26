// Inbox: select messages; copy them, forward them to other chats or another app, download media.
/* global WA, api, esc, showAdminToast, waName, waAvatar, waWindowLeft, waLineOf, waCopyText, waSetReply, waIsMobile, mHaptic */
const WA_FWD_MAX = 5;

const waHasFile = m => !!(m.media_url && ['image', 'video', 'audio', 'document', 'sticker'].includes(m.media_type || m.type));
const waHasPlace = m => (m.media_type || m.type) === 'location' && m.location?.lat != null;
const waCanForward = (m, text) => !m._local && !!(waHasFile(m) || waHasPlace(m) || text);
function waFwdText(m) {
  if (waHasPlace(m)) return `${m.location.name ? m.location.name + '\n' : ''}https://maps.google.com/?q=${m.location.lat},${m.location.lng}`;
  return m.text || '';
}

function waFileName(m, type) {
  if (m.media_filename) return m.media_filename;
  const t = m.media_type || m.type;
  const ext = (m.media_url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i) || [])[1] || (type || m.media_mime || '').split(';')[0].split('/')[1] || 'bin';
  const d = new Date(m.created_at), p = n => String(n).padStart(2, '0');
  return `StayDekho-${({ image: 'photo', video: 'video', audio: 'audio', sticker: 'sticker' })[t] || 'file'}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}-${String(m.id).slice(-4)}.${ext.toLowerCase()}`;
}
async function waFetchFile(m) {
  const r = await api.waMediaFile(m.id);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
  const blob = await r.blob();
  return new File([blob], waFileName(m, blob.type), { type: blob.type });
}

async function waDownloadMsg(ids, btn) {
  const ms = WA.msgs.filter(m => [].concat(ids).includes(m.id) && waHasFile(m));
  if (!ms.length || btn?.disabled) return;
  if (btn) btn.disabled = true;
  let bad = '';
  for (const [i, m] of ms.entries()) {
    showAdminToast(ms.length > 1 ? `Downloading ${i + 1} of ${ms.length}…` : 'Downloading…', 'success');
    try {
      const f = await waFetchFile(m), url = URL.createObjectURL(f), a = document.createElement('a');
      a.href = url; a.download = f.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      if (i < ms.length - 1) await new Promise(r => setTimeout(r, 400));   // browsers drop downloads fired together
    } catch (e) { bad = e.message; }
  }
  if (bad) showAdminToast('Could not download: ' + bad, 'error');
  if (btn) btn.disabled = false;
}

// ── select messages: long press on a phone, ☑ on desktop ──
const waTextOf = m => document.querySelector(`#wam-${CSS.escape(m.id)} .txt`)?.textContent || (waHasPlace(m) ? waFwdText(m) : '');
const waPicked = () => WA.msgs.filter(m => WA.sel?.has(m.id));
function waPick(id) {
  if (!WA.sel) { WA.sel = new Set(); window.getSelection()?.removeAllRanges(); document.querySelectorAll('#wa-thread-body .wa-msg.tap').forEach(x => x.classList.remove('tap')); }
  if (!WA.sel.delete(id)) WA.sel.add(id);
  document.getElementById('wam-' + id)?.classList.toggle('picked', WA.sel.has(id));
  if (!WA.sel.size) WA.sel = null;
  waSelBar();
}
function waSelClear() {
  if (!WA.sel) return;
  WA.sel = null;
  document.querySelectorAll('#wa-thread-body .wa-msg.picked').forEach(x => x.classList.remove('picked'));
  waSelBar();
}
function waSelBar() {
  const pane = document.querySelector('.wa-thread-pane');
  let bar = document.getElementById('wa-selbar');
  document.getElementById('wa-thread-body').classList.toggle('selecting', !!WA.sel);
  if (!WA.sel) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'wa-selbar'; pane.append(bar); }
  const ms = waPicked(), b = (cls, icon, label) => `<button type="button" class="${cls}" title="${label}">${icon}<span>${label}</span></button>`;
  bar.innerHTML = `<button type="button" class="x" aria-label="Cancel">✕</button><b>${ms.length}</b>`
    + (ms.length === 1 && ms[0].wa_message_id ? b('r', '↩', 'Reply') : '')
    + (ms.some(waTextOf) ? b('c', '⧉', 'Copy') : '')
    + (ms.some(waHasFile) ? b('d', '⬇', 'Download') : '')
    + (ms.every(m => waCanForward(m, waTextOf(m))) ? b('f', '↪', 'Forward') : '');
  const on = (q, fn) => { const e = bar.querySelector(q); if (e) e.onclick = () => { const ids = ms.map(m => m.id), text = ms.map(waTextOf).filter(Boolean).join('\n'); waSelClear(); fn(ids, text); }; };
  on('.x', () => {}); on('.r', ids => waSetReply(ids[0])); on('.c', (ids, text) => waCopyText(text));
  on('.d', ids => waDownloadMsg(ids)); on('.f', ids => waForwardMsg(ids));
}
(function waSelectGestures() {
  let timer = null, at = null, eat = false;
  const stop = () => { clearTimeout(timer); timer = null; };
  document.addEventListener('touchstart', e => {
    stop(); eat = false;
    const el = e.touches.length === 1 && e.target.closest?.('#wa-thread-body .wa-msg');
    if (!el || WA.sel || e.target.closest('.acts,audio,video')) return;
    at = [e.touches[0].clientX, e.touches[0].clientY];
    timer = setTimeout(() => { eat = true; waPick(el.id.slice(4)); if (typeof mHaptic === 'function') mHaptic(15); }, 450);
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (timer && Math.hypot(e.touches[0].clientX - at[0], e.touches[0].clientY - at[1]) > 10) stop();
  }, { passive: true });
  document.addEventListener('touchend', e => { stop(); if (eat) { if (e.cancelable) e.preventDefault(); eat = false; } }, { passive: false });
  document.addEventListener('touchcancel', stop);
  // The browser's own long-press menu (photo, link) would cover ours.
  document.addEventListener('contextmenu', e => { if (matchMedia('(hover:none)').matches && e.target.closest?.('#wa-thread-body .wa-msg')) e.preventDefault(); });
  // While selecting, a tap anywhere on a message only picks it: no photo, link or file opens.
  document.addEventListener('click', e => {
    const el = WA.sel && e.target.closest?.('#wa-thread-body .wa-msg');
    if (el) { e.preventDefault(); e.stopPropagation(); waPick(el.id.slice(4)); }
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && WA.sel) waSelClear(); });
})();

function waForwardMsg(ids) {
  const ms = WA.msgs.filter(x => [].concat(ids).includes(x.id)), m = ms[0], many = ms.length > 1, files = ms.filter(waHasFile);
  if (!m) return;
  const done = {};   // chat id → how many of these it already has, so "send again" never repeats one
  document.querySelectorAll('#wa-thread-body .wa-msg.tap').forEach(x => x.classList.remove('tap'));
  const from = WA.active, picked = new Set(), failed = {};
  const kind = waHasFile(m) ? ({ image: '📷 Photo', video: '🎥 Video', audio: '🎤 Audio', document: '📄 ' + (m.media_filename || 'Document'), sticker: '🙂 Sticker' })[m.media_type || m.type] : waHasPlace(m) ? '📍 Location' : '';
  const d = document.createElement('dialog');
  d.className = 'wa-fwd';
  d.innerHTML = `<header><b>Forward to</b><button type="button" class="x" aria-label="Close">✕</button></header>
    <div class="what">${esc(many ? `${ms.length} messages` : [kind, waHasPlace(m) ? '' : m.text].filter(Boolean).join(' · ').slice(0, 160))}</div>
    <input type="search" placeholder="Search name or number" autocomplete="off"/>
    <div class="list"></div>
    <footer>${navigator.share ? '<button type="button" class="out">Other app</button>' : ''}<button type="button" class="go" disabled>Send</button></footer>`;
  const $ = q => d.querySelector(q), list = $('.list'), go = $('.go');
  const draw = () => {
    const q = $('input').value.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const rows = WA.leads.filter(l => l.id !== from && (!q || waName(l).toLowerCase().includes(q) || (digits.length > 2 && String(l.phone).includes(digits))))
      .map(l => { const left = waWindowLeft(l); return { l, shut: left !== null && left <= 0 }; })
      .sort((a, b) => a.shut - b.shut || new Date(b.l.last_msg_at || 0) - new Date(a.l.last_msg_at || 0)).slice(0, 60);
    list.innerHTML = rows.map(({ l, shut }) => `<label class="${shut ? 'shut' : ''}"><input type="checkbox" value="${esc(l.id)}" ${picked.has(l.id) ? 'checked' : ''} ${shut ? 'disabled' : ''}/>${waAvatar(l, true)}
      <span><b>${esc(waName(l))}</b><small>${failed[l.id] ? `<em>⚠ ${esc(failed[l.id])}</em>` : shut ? '24h window closed' : `+${esc(l.phone)}${waLineOf(l) === 'guests' ? ' · Guest Messages' : ''}`}</small></span></label>`).join('') || '<p>No chat found</p>';
    go.disabled = !picked.size; go.textContent = picked.size ? `Send to ${picked.size}` : 'Send';
  };
  $('input').oninput = draw;
  list.onchange = e => {
    if (e.target.checked && picked.size >= WA_FWD_MAX) { e.target.checked = false; go.textContent = `Up to ${WA_FWD_MAX} chats at a time`; return; }
    picked[e.target.checked ? 'add' : 'delete'](e.target.value); draw();
  };
  go.onclick = async () => {
    let sent = 0;
    const ids = [...picked];
    d.classList.add('busy'); go.disabled = true;
    for (const id of ids) {
      go.textContent = `Sending ${sent + 1} of ${ids.length}…`;
      try { for (let i = done[id] || 0; i < ms.length; i++) { await waForwardTo(id, ms[i]); done[id] = i + 1; } picked.delete(id); delete failed[id]; sent++; }
      catch (e) { failed[id] = e.message || 'Not sent'; }
    }
    d.classList.remove('busy');
    if (!picked.size) { d.close(); showAdminToast(`✓ Forwarded to ${sent} chat${sent > 1 ? 's' : ''}`, 'success'); } else draw();
  };
  const out = $('.out');
  let file = null;   // the loaded files
  if (out) out.onclick = async () => {
    try {
      if (files.length && !file) { out.disabled = true; out.textContent = 'Loading…'; const got = []; for (const x of files) got.push(await waFetchFile(x)); file = got; }
      const text = ms.filter(x => !waHasFile(x)).map(waFwdText).join('\n');
      const data = { ...(file ? { files: file } : {}), ...(text ? { text } : {}) };
      if (file && !navigator.canShare?.(data)) { out.textContent = 'Can’t share this file'; return; }
      out.disabled = false; out.textContent = 'Other app';
      await navigator.share(data); d.close();
    } catch (e) {
      out.disabled = false;
      // A slow file outlives the tap that started it; the browser wants a fresh one.
      out.textContent = e.name === 'NotAllowedError' && file ? 'Ready, tap to share' : e.name === 'AbortError' ? 'Other app' : 'Try again';
    }
  };
  $('.x').onclick = () => d.close();
  d.oncancel = e => { if (d.classList.contains('busy')) e.preventDefault(); };
  d.onclick = e => { if (e.target === d && !d.classList.contains('busy')) d.close(); };
  d.onclose = () => d.remove();
  draw(); document.body.append(d); d.showModal();
  if (document.activeElement?.type === 'search') document.activeElement.blur();   // keep the phone keyboard down
}

function waForwardTo(leadId, m) {
  if (!waHasFile(m)) return api.waReplyTo(leadId, waFwdText(m));
  // WhatsApp takes no webp photos, and a sticker goes on as a photo.
  const pic = ['image', 'sticker'].includes(m.media_type || m.type), webp = pic && /res\.cloudinary\.com.*\.webp$/i.test(m.media_url);
  return api.waSendMedia(leadId, webp ? m.media_url.replace(/\.webp$/i, '.png') : m.media_url, m.text || '', pic ? 'image' : m.media_type || m.type,
    { filename: m.media_filename || '', mime: webp ? 'image/png' : m.media_mime || '' });
}
