/* ═══════════════════════════════════════════════════════
   StayDekho API — auto-fallback, session cache, retry
   Primary  : api.staydekho.com   (custom domain ✅)
   Fallback : staydekho-production.up.railway.app
   If primary network-errors → auto-switches to fallback
   Working URL is remembered for the whole browser session
═══════════════════════════════════════════════════════ */

/* ── Cloudinary image transform helper ──────────────────
   Every property/hero image comes back from the API as an untransformed
   Cloudinary original. Insert f_auto,q_auto,w_<width> right after /upload/
   so the browser gets a right-sized WebP/AVIF instead of the full original
   (measured ~35% smaller). Use everywhere a Cloudinary URL is rendered as
   an <img> — hero slides, property cards, detail galleries, guest photos,
   reel posters — instead of using p.image / p.main_image directly. */
function cldUrl(url, width) {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('res.cloudinary.com') || !url.includes('/upload/')) return url;
  if (/\/upload\/[^/]*f_auto/.test(url)) return url; // already transformed
  return url.replace('/upload/', `/upload/f_auto,q_auto,w_${width}/`);
}
window.cldUrl = cldUrl;

const _h     = window.location.hostname;
const _local = !_h || _h === 'localhost' || _h === '127.0.0.1';

const _URLS = _local
  ? ['http://localhost:5000/api']
  : [
      'https://api.staydekho.com/api',
      'https://staydekho-production.up.railway.app/api',
    ];

// Use last known working URL from this session, else primary
let API = (_local ? null : sessionStorage.getItem('_sd_api')) || _URLS[0];

function getToken()   { return localStorage.getItem('sd_token'); }
function getUser()    { return JSON.parse(localStorage.getItem('sd_user') || 'null'); }
function isAdmin()    { return getUser()?.role === 'admin'; }
function isLoggedIn() { return !!getToken(); }

// Internal: try a request on a specific URL index, auto-fallback on network error
async function _doRequest(method, path, body, urlIdx) {
  const url = _URLS[urlIdx] || _URLS[0];
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${url}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (_netErr) {
    // Network / DNS error — try next URL in list
    if (!_local && urlIdx + 1 < _URLS.length) {
      API = _URLS[urlIdx + 1];
      sessionStorage.setItem('_sd_api', API);
      return _doRequest(method, path, body, urlIdx + 1);
    }
    throw new Error('Cannot reach server. Please check your internet connection.');
  }

  // Cache the URL that just worked
  if (!_local && url !== sessionStorage.getItem('_sd_api')) {
    API = url;
    sessionStorage.setItem('_sd_api', url);
  }

  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // Token expired or invalid — clear and redirect to login
    localStorage.removeItem('sd_token');
    localStorage.removeItem('sd_user');
    const cur = location.pathname.split('/').pop() || '';
    if (cur !== 'login.html') location.href = 'login.html?expired=1';
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

async function request(method, path, body) {
  return _doRequest(method, path, body, _URLS.indexOf(API) >= 0 ? _URLS.indexOf(API) : 0);
}

async function uploadRequest(method, path, formData) {
  const url = API;
  const headers = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${url}${path}`, { method, headers, body: formData });
  } catch (_netErr) {
    // Fallback for uploads too
    const fallback = _URLS.find(u => u !== url);
    if (!_local && fallback) {
      API = fallback;
      sessionStorage.setItem('_sd_api', API);
      return uploadRequest(method, path, formData);
    }
    throw new Error('Cannot reach server. Please check your internet connection.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

const api = {
  sendOtp:   (phone)      => request('POST', '/auth/send-otp',   { phone }),
  verifyOtp: (phone, otp, name) => request('POST', '/auth/verify-otp', { phone, otp, name }).then(d => {
    localStorage.setItem('sd_token', d.token);
    localStorage.setItem('sd_user',  JSON.stringify(d.user));
    return d;
  }),

  verifyMsg91Token: (access_token, name, email) => request('POST', '/auth/verify-msg91-token', { access_token, name, email }).then(d => {
    localStorage.setItem('sd_token', d.token);
    localStorage.setItem('sd_user',  JSON.stringify(d.user));
    return d;
  }),
  updateName: (name) => request('PUT', '/auth/me', { name }),

  register: (body) => request('POST', '/auth/register', body),
  login: (email, password) => request('POST', '/auth/login', { email, password }).then(d => {
    localStorage.setItem('sd_token', d.token);
    localStorage.setItem('sd_user', JSON.stringify(d.user));
    return d;
  }),
  logout: () => {
    localStorage.removeItem('sd_token');
    localStorage.removeItem('sd_user');
    window.location.href = 'login.html';
  },
  me: () => request('GET', '/auth/me').then(d => d.user || d),
  updateMe: (body) => request('PUT', '/auth/me', body).then(d => {
    if (d.user) localStorage.setItem('sd_user', JSON.stringify(d.user));
    return d.user || d;
  }),
  isLoggedIn,
  requireLogin: () => {
    showToast('Please login to continue', 'info');
    setTimeout(() => { window.location.href = 'login.html?redirect=' + encodeURIComponent(location.href); }, 800);
  },

  listProperties: (params = {}) => {
    const mapped = { ...params };
    if (mapped.q) { mapped.location = mapped.q; delete mapped.q; }
    Object.keys(mapped).forEach(k => (mapped[k] == null || mapped[k] === '') && delete mapped[k]);
    const q = new URLSearchParams(mapped).toString();
    return request('GET', `/properties${q ? '?' + q : ''}`);
  },
  getProperty:    (id)       => request('GET',    `/properties/${id}`),
  createProperty: (body)     => request('POST',   '/properties', body),
  updateProperty: (id, body) => request('PUT',    `/properties/${id}`, body),
  deleteProperty: (id)       => request('DELETE', `/properties/${id}`),

  listBookings:  ()     => request('GET',  '/bookings'),
  getBooking:    (id)   => request('GET',  `/bookings/${id}`),
  createBooking: (body) => {
    const b = { ...body };
    if (b.check_in)  { b.checkin  = b.check_in;  delete b.check_in; }
    if (b.check_out) { b.checkout = b.check_out; delete b.check_out; }
    return request('POST', '/bookings', b);
  },
  bookingClash: (property_id, checkin, checkout) => request('GET', '/admin/booking-clash?' + new URLSearchParams({ property_id, checkin, checkout })),
  updateBookingStatus: (id, status, opts) => request('PUT', `/bookings/${id}/status`, { ...opts, status }),
  cancelInfo:          (id)         => request('GET',    `/bookings/${id}/cancel-info`),
  markBalancePaid:     (id)         => request('PUT',    `/bookings/${id}/balance-paid`, {}),
  cancelBooking:       (id)         => request('DELETE', `/bookings/${id}`),

  toggleWishlist: async (propertyId) => {
    const id = String(propertyId); // MongoDB ObjectId is a string — never convert to Number
    if (isLoggedIn()) {
      const ids = await request('GET', '/wishlist/ids').then(d => d.ids).catch(() => []);
      if (ids.includes(id)) {
        return request('DELETE', `/wishlist/${id}`);
      } else {
        return request('POST', `/wishlist/${id}`);
      }
    }
    const key = 'sd_wishlist';
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    const idx  = list.indexOf(id);
    const wishlisted = idx === -1;
    if (wishlisted) list.push(id);
    else            list.splice(idx, 1);
    localStorage.setItem(key, JSON.stringify(list));
    return Promise.resolve({ wishlisted });
  },
  getWishlistIds: () => {
    if (isLoggedIn()) return request('GET', '/wishlist/ids').then(d => d.ids).catch(() => []);
    return Promise.resolve(JSON.parse(localStorage.getItem('sd_wishlist') || '[]'));
  },
  getWishlist: () => JSON.parse(localStorage.getItem('sd_wishlist') || '[]'),

  createOrder:      (booking_id) => request('POST', '/payments/create-order', { booking_id }),
  verifyPayment:    (body)       => request('POST', '/payments/verify', body),
  createGuestOrder: (body)       => request('POST', '/payments/create-guest-order', body),
  confirmBooking:   (body)       => request('POST', '/payments/confirm-booking', body),
  listPayments:     ()           => request('GET',  '/payments'),

  myListings:   ()    => api.listProperties(),
  hostBookings: ()    => api.listBookings(),

  myBookings: () => api.listBookings(),
  myTrips: () => api.listBookings().then(d => {
    const bookings = (d.bookings || []).map(b => {
      // property_id comes as a populated object from backend — extract just the ID string
      const propIdRaw = b.property_id;
      const propId = (propIdRaw && typeof propIdRaw === 'object')
        ? (propIdRaw._id || propIdRaw.id || '').toString()
        : String(propIdRaw || '');
      let mainImg = null;
      try { mainImg = JSON.parse(b.property_images || '[]')[0] || null; } catch(e){}
      return {
        ...b,
        property_id:    propId,
        title:          b.property_name || b.title || 'Property',
        main_image:     mainImg,
        check_in:       b.checkin  || b.check_in,
        check_out:      b.checkout || b.check_out,
        total:          b.total_amount || b.amount || b.total || 0,
        amount:         b.amount || 0,
        total_amount:   b.total_amount || null,
        balance_amount: b.balance_amount || null,
        balance_paid:   b.balance_paid   || false,
      };
    });
    return { bookings };
  }),
  wishlist: () => {
    if (isLoggedIn()) return request('GET', '/wishlist');
    const ids = JSON.parse(localStorage.getItem('sd_wishlist') || '[]');
    if (!ids.length) return Promise.resolve({ properties: [] });
    return api.listProperties().then(d => ({
      properties: (d.properties || []).filter(p => ids.includes(p.id))
    }));
  },

  listReviews:   (property_id) => request('GET', `/reviews?property_id=${property_id}`),
  createReview:  (body)        => request('POST', '/reviews', body),
  updateReview:  (id, body)    => request('PUT',  `/reviews/${id}`, body),
  deleteReview:  (id)          => request('DELETE', `/reviews/${id}`),

  submitContact: (body) => request('POST', '/contact', body),

  forgotPassword: (phone)                  => request('POST', '/auth/forgot-password', { phone }),
  resetPassword:  (phone, otp, password)   => request('POST', '/auth/reset-password',  { phone, otp, password }),

  googleLogin: (credential) => request('POST', '/auth/google', { credential }).then(d => {
    localStorage.setItem('sd_token', d.token);
    localStorage.setItem('sd_user',  JSON.stringify(d.user));
    return d;
  }),

  uploadImage: (file) => {
    const fd = new FormData();
    fd.append('image', file);
    return uploadRequest('POST', '/uploads/image', fd);
  },

  getAvailability:  (property_id)         => request('GET',  `/properties/${property_id}/availability`),
  getDatePrices:    (property_id)         => request('GET',  `/properties/${property_id}/date-prices`),
  saveDatePrices:   (property_id, prices) => request('POST', `/properties/${property_id}/date-prices`, { prices }),

  adminStats:    () => request('GET', '/admin/stats'),
  adminUsers:    () => request('GET', '/admin/users'),
  setUserRole:   (id, role, permissions, password) => request('PUT', `/admin/users/${id}/role`, { role, permissions, password }),
  createTeamMember: (body) => request('POST', '/admin/team', body),
  adminReviews:  () => request('GET', '/admin/reviews'),
  adminToday:    () => request('GET', '/admin/today'),
  adminBookings: (params = {}) => {
    Object.keys(params).forEach(k => (params[k] == null || params[k] === '') && delete params[k]);
    const q = new URLSearchParams(params).toString();
    return request('GET', `/admin/bookings${q ? '?' + q : ''}`);
  },

  // ── Operations / PMS ──────────────────────────────────
  getPlatformSettings:    () => request('GET', '/operations/platform-settings'),
  updatePlatformSettings: (body) => request('PUT', '/operations/platform-settings', body),
  listBookingsLog:        (params = {}) => {
    Object.keys(params).forEach(k => (params[k] == null || params[k] === '') && delete params[k]);
    const q = new URLSearchParams(params).toString();
    return request('GET', `/operations/bookings-log${q ? '?' + q : ''}`);
  },
  createBookingLog: (body) => request('POST', '/operations/bookings-log', body),
  updateBookingLog: (id, body) => request('PUT', `/operations/bookings-log/${id}`, body),
  deleteBookingLog: (id) => request('DELETE', `/operations/bookings-log/${id}`),
  listCleaningTasks: (property_id) => request('GET', `/operations/cleaning${property_id ? '?property_id=' + property_id : ''}`),
  saveCleaningTask:  (body) => request('POST', '/operations/cleaning', body),
  deleteCleaningTask:(id) => request('DELETE', `/operations/cleaning/${id}`),
  listExpenses:  (property_id) => request('GET', `/operations/expenses${property_id ? '?property_id=' + property_id : ''}`),
  createExpense: (body) => request('POST', '/operations/expenses', body),
  updateExpense: (id, body) => request('PUT', `/operations/expenses/${id}`, body),
  deleteExpense: (id) => request('DELETE', `/operations/expenses/${id}`),
  opsDashboard:    (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/operations/dashboard${q ? '?' + q : ''}`);
  },
  opsMonthlyReport: (property_id) => request('GET', `/operations/monthly-report${property_id ? '?property_id=' + property_id : ''}`),
  opsPayoutSummary: (property_id) => request('GET', `/operations/payout-summary${property_id ? '?property_id=' + property_id : ''}`),

  // ── WhatsApp Inbox (Interakt) ─────────────────────────
  waLeads:     () => request('GET',  '/wa/leads'),
  waMessages:  (leadId) => request('GET',  `/interakt/leads/${leadId}/messages`),
  waReply:     (leadId, text) => request('POST', `/interakt/leads/${leadId}/reply`, { text }),
  waMarkRead:  (leadId) => request('POST', `/interakt/leads/${leadId}/read`),
  waSetStatus: (leadId, status) => request('PUT', `/interakt/leads/${leadId}/status`, { status }),
  waSetNotes:  (leadId, notes) => request('PUT', `/interakt/leads/${leadId}/notes`, { notes }),
  waSendMedia: (leadId, url, caption, media_type, extra = {}) => request('POST', `/interakt/leads/${leadId}/send-media`, { url, caption, media_type, ...extra }),
  waSendInvoice:   (id, booking_id) => request('POST', `/wa/leads/${id}/send-invoice`, { booking_id }),
  waQuoteOptions:  (q) => request('GET', '/wa/quote/options?' + new URLSearchParams(q)),
  waQuotes:        (id) => request('GET', `/wa/leads/${id}/quotes`),
  waQuoteDismiss:  (id) => request('POST', `/wa/leads/${id}/quote-ready/dismiss`),
  waQuoteSend:     (id, body) => request('POST', `/wa/leads/${id}/quote`, body),
  waPayLinks:      (id) => request('GET', `/wa/leads/${id}/pay-links`),
  waPayLinkCreate: (id, body) => request('POST', `/wa/leads/${id}/pay-link`, body),
  waPayLinkCancel: (linkId) => request('POST', `/wa/pay-links/${linkId}/cancel`),
  waUpload: (file) => { const fd = new FormData(); fd.append('file', file); return uploadRequest('POST', '/wa/upload', fd); },
  waSendTemplate: (leadId, template_name, language, params) => request('POST', `/interakt/leads/${leadId}/send-template`, { template_name, language, params }),
  waAssign: (leadId, assigned_to) => request('PUT', `/interakt/leads/${leadId}/assign`, { assigned_to }),
  waHealth: () => request('GET', '/wa/health'),
  waMe:          () => request('GET', '/wa/me'),
  waLead:        (id) => request('GET', `/wa/leads/${id}`),
  waUpdateLead:  (id, body) => request('PUT', `/wa/leads/${id}`, body),
  waAssignUser:  (id, user_id) => request('PUT', `/wa/leads/${id}/assign`, { user_id }),
  waReplyTo:     (id, text, reply_to) => request('POST', `/wa/leads/${id}/reply`, { text, reply_to }),
  waAgents:      () => request('GET', '/wa/agents'),
  waTemplates:   (line) => request('GET', '/wa/templates' + (line ? `?line=${encodeURIComponent(line)}` : '')),
  waQuickReplies:      () => request('GET', '/wa/quick-replies'),
  waAddQuickReply:     (body) => request('POST', '/wa/quick-replies', body),
  waEditQuickReply:    (id, body) => request('PUT', `/wa/quick-replies/${id}`, body),
  waDeleteQuickReply:  (id) => request('DELETE', `/wa/quick-replies/${id}`),
  waPushKey:       () => request('GET', '/wa/push/key'),
  waPushSubscribe: (subscription) => request('POST', '/wa/push/subscribe', { subscription }),
  waPushTest:      () => request('POST', '/wa/push/test'),
  waAutoReply:     () => request('GET', '/wa/autoreply'),
  waSaveAutoReply: (body) => request('PUT', '/wa/autoreply', body),
  waTestAutoReply: (phone, message) => request('POST', '/wa/autoreply/test', { phone, message }),
  waTeamReport:     (days) => request('GET', `/wa/team-report?days=${Number(days)}`),
  waSourceReport:   (days) => request('GET', `/wa/source-report?days=${Number(days)}`),
  waAutoAssign:     () => request('GET', '/wa/autoassign'),
  waSaveAutoAssign: (body) => request('PUT', '/wa/autoassign', body),
  waAssignOld:      (days) => request('GET', `/wa/autoassign/old?days=${Number(days)}`),
  waAssignOldSplit: (days, confirm_count) => request('POST', '/wa/autoassign/old', { days: Number(days), confirm_count }),
  waArCatchup:     () => request('GET', '/wa/autoreply/catchup'),
  waArCatchupSend: (confirm_count, exclude = []) => request('POST', '/wa/autoreply/catchup', { confirm_count, exclude }),
  // EventSource can't set an Authorization header, so the token rides in the URL.
  // Short-lived stream-only ticket — the login token never goes in a URL.
  waStreamUrl:   async () => { const { ticket } = await request('POST', '/wa/stream-ticket'); return `${API}/wa/stream?ticket=${encodeURIComponent(ticket)}`; },
  waNotifications: (status) => request('GET', '/wa/notifications' + (status ? `?status=${status}` : '')),
  waLeadBookings:  (id) => request('GET', `/wa/leads/${id}/bookings`),
  crmContacts:     (params) => request('GET', '/crm/contacts?' + new URLSearchParams(params || {})),
  crmSegments:     () => request('GET', '/crm/segments'),
  crmSaveSegment:  (body) => request('POST', '/crm/segments', body),
  crmDeleteSegment:(id) => request('DELETE', `/crm/segments/${encodeURIComponent(id)}`),
  crmContact:      (key) => request('GET', `/crm/contacts/${encodeURIComponent(key)}`),
  crmSave:         (key, body) => request('PUT', `/crm/contacts/${encodeURIComponent(key)}`, body),
  crmLookup:       (phone) => request('GET', `/crm/lookup?phone=${encodeURIComponent(phone)}`),
  // Raw file (not JSON) — the inbox fetches it with the auth header itself.
  waMediaFile:     (msgId) => fetch(`${API}/wa/media/${msgId}`, { headers: { Authorization: 'Bearer ' + (getToken() || '') } }),

  getSiteSettings:    () => request('GET', '/site-settings'),
  getPublicStats:     () => request('GET', '/site-settings/public-stats'),
  updateSiteSettings: (settings) => request('PUT', '/site-settings', { settings }),

  uploadBrochure: (propertyId, file) => {
    const fd = new FormData();
    fd.append('brochure', file);
    return uploadRequest('POST', `/uploads/brochure/${propertyId}`, fd);
  },
  uploadAvatar: (file) => {
    const fd = new FormData();
    fd.append('avatar', file);
    return uploadRequest('POST', '/uploads/avatar', fd);
  },

  icalForProperty:    (id)        => request('GET',    `/ical/property/${id}`),
  addIcalSource:      (id, body)  => request('POST',   `/ical/property/${id}/sources`, body),
  deleteIcalSource:   (id)        => request('DELETE', `/ical/sources/${id}`),
  syncIcal:           (body = {}) => request('POST',   '/ical/sync', body),

  listGuides:    ()        => request('GET',    '/guides'),
  getGuide:      (slug)    => request('GET',    `/guides/${slug}`),
  createGuide:   (body)    => request('POST',   '/guides', body),
  updateGuide:   (id, b)   => request('PUT',    `/guides/${id}`, b),
  deleteGuide:   (id)      => request('DELETE', `/guides/${id}`),

  listBlogPosts:  (params = {}) => {
    const q = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([,v]) => v))).toString();
    return request('GET', `/blog${q ? '?' + q : ''}`);
  },
  getBlogPost:    (slug)       => request('GET',    `/blog/${slug}`),
  createBlogPost: (body)       => request('POST',   '/blog', body),
  updateBlogPost: (id, body)   => request('PUT',    `/blog/${id}`, body),
  deleteBlogPost: (id)         => request('DELETE', `/blog/${id}`),

  listMyAddonRequests: ()         => request('GET',  '/addons/mine'),
  createAddonRequest:  (body)     => request('POST', '/addons', body),
  listAddonRequests:   ()         => request('GET',  '/addons'),
  setAddonStatus:      (id, s)    => request('PUT',  `/addons/${id}/status`, { status: s }),

  listReels:    ()          => request('GET', '/reels'),
  listAllReels: ()          => request('GET', '/reels/all'),
  createReel:   (fd)        => uploadRequest('POST',  '/reels',        fd),
  updateReel:   (id, fd)    => uploadRequest('PUT',   `/reels/${id}`, fd),
  deleteReel:   (id)        => request('DELETE', `/reels/${id}`),

  openRazorpay({ order_id, amount, currency, key_id, booking, onSuccess, onError }) {
    const options = {
      key:         key_id,
      amount,
      currency,
      name:        'StayDekho',
      description: `Booking — ${booking.property_name || booking.title || 'Villa Stay'}`,
      order_id,
      prefill: {
        name:    booking.guest_name  || getUser()?.name  || '',
        email:   booking.guest_email || getUser()?.email || '',
        contact: booking.guest_phone || getUser()?.phone || '',
      },
      theme: { color: '#8B1717' },
      handler: async (response) => {
        try {
          const result = await api.verifyPayment({
            razorpay_order_id:   response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature:  response.razorpay_signature,
            booking_id:          booking.id || booking._id,
          });
          if (onSuccess) onSuccess(result);
        } catch (err) {
          if (onError) onError(err);
        }
      },
      modal: {
        ondismiss: () => { if (onError) onError(new Error('Payment cancelled')); }
      }
    };
    const rzp = new window.Razorpay(options);
    rzp.open();
  }
};

function showToast(msg, type = 'info') {
  if (window._toastTimeout) clearTimeout(window._toastTimeout);
  let t = document.getElementById('_sd_toast');
  if (!t) {
    t = document.createElement('div');
    t.id = '_sd_toast';
    t.style.cssText = 'position:fixed;bottom:24px;right:24px;padding:12px 20px;border-radius:10px;font-family:Inter,sans-serif;font-size:14px;font-weight:600;z-index:9999;box-shadow:0 4px 20px rgba(0,0,0,.15);transition:opacity .3s;max-width:320px';
    document.body.appendChild(t);
  }
  const colors = { success: '#16a34a', error: '#dc2626', info: '#1d4ed8' };
  t.style.background = colors[type] || '#1d4ed8';
  t.style.color      = '#fff';
  t.style.opacity    = '1';
  t.textContent      = msg;
  window._toastTimeout = setTimeout(() => { t.style.opacity = '0'; }, 3000);
}

window.api        = api;
window.getToken   = getToken;
window.getUser    = getUser;
window.isAdmin    = isAdmin;
window.isLoggedIn = isLoggedIn;
window.showToast  = window.showToast || showToast;