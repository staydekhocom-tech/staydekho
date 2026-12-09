const router  = require('express').Router();
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const axios   = require('axios');
const { User, OTP } = require('../db/models');
const { protect } = require('../middleware/auth');
const { sendOtpSMS } = require('../services/sms');
const crypto = require('crypto');
const { isLocked, recordFail, clearFails, lockMsg, serverError, randomOtp, safeEqual } = require('../utils/security');

// tv = token_version: bumping it on the user (password reset) kills every
// token issued before. Admin/team tokens are additionally capped at 7 days
// in middleware/auth.js regardless of this expiry.
function signToken(user) {
  const id = String(user._id || user.id);
  const exp = (user.role === 'admin' || user.role === 'team') ? '7d' : '90d';
  return jwt.sign({ id, tv: user.token_version || 0 }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: exp });
}

// OTPs are stored hashed (keyed by phone) so a DB leak doesn't leak live codes.
function hashOtp(phone, otp) {
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${phone}:${otp}`).digest('hex');
}
const OTP_MAX_TRIES = 5;   // wrong guesses per code before it is burned

// Issue a fresh OTP for a phone. Throttled per phone (SMS cost + SMS-bombing):
// max 4 sends per 30 min, and at least 45 s between sends.
async function issueOtp(ph) {
  const left = await isLocked(`otp-send:${ph}`);
  if (left) { const e = new Error(lockMsg(left)); e.status = 429; throw e; }
  const last = await OTP.findOne({ phone: ph }).sort({ _id: -1 }).lean();
  if (last && Date.now() - new Date(last.created_at).getTime() < 45e3) {
    const e = new Error('Please wait a few seconds before requesting another OTP.'); e.status = 429; throw e;
  }
  await recordFail(`otp-send:${ph}`, { max: 4, windowMs: 30 * 60e3, lockMs: 30 * 60e3 });
  const otp = randomOtp(6);
  await OTP.deleteMany({ phone: ph });
  await OTP.create({ phone: ph, otp: hashOtp(ph, otp), expires_at: new Date(Date.now() + 10 * 60 * 1000), used: false, attempts: 0 });
  return otp;
}

// Checks a submitted code. Returns null on success, or an error string.
// Burns the code after OTP_MAX_TRIES wrong guesses, and locks the phone for
// 30 min after 10 wrong guesses across codes (stops "request new OTP, guess 5, repeat").
async function checkOtp(ph, otp) {
  const left = await isLocked(`otp-verify:${ph}`);
  if (left) return { status: 429, error: lockMsg(left) };
  const record = await OTP.findOne({ phone: ph, used: false }).sort({ _id: -1 });
  if (!record) return { status: 400, error: 'OTP not found. Please request a new one.' };
  if (record.expires_at < new Date()) {
    await OTP.deleteMany({ phone: ph });
    return { status: 400, error: 'OTP expired. Please request a new one.' };
  }
  if (!/^\d{6}$/.test(String(otp)) || !safeEqual(record.otp, hashOtp(ph, String(otp)))) {
    record.attempts = (record.attempts || 0) + 1;
    if (record.attempts >= OTP_MAX_TRIES) await OTP.deleteOne({ _id: record._id });
    else await record.save();
    const l = await recordFail(`otp-verify:${ph}`, { max: 10, windowMs: 60 * 60e3, lockMs: 30 * 60e3 });
    if (l) return { status: 429, error: lockMsg(l) };
    return { status: 400, error: record.attempts >= OTP_MAX_TRIES
      ? 'Too many wrong attempts. Please request a new OTP.'
      : 'Incorrect OTP. Please try again.' };
  }
  // Atomic single-use claim: two parallel requests can't both succeed.
  const claimed = await OTP.findOneAndUpdate({ _id: record._id, used: false }, { used: true });
  if (!claimed) return { status: 400, error: 'OTP already used. Please request a new one.' };
  await clearFails(`otp-verify:${ph}`);
  return null;
}

function cleanPhone(phone) {
  return String(phone).replace(/\D/g, '').slice(-10); // last 10 digits
}

// Normalize any phone (with/without +91, spaces, etc.) to a clean 10-digit number,
// ya null agar valid number nahi hai. Isse DB mein hamesha ek hi format rehta hai.
function normalizePhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 10) return null;
  return digits.slice(-10);
}

// Indian mobile: 10 digits, starting with 6/7/8/9 (per TRAI spec)
function isValidIndianMobile(ph) {
  return /^[6-9]\d{9}$/.test(ph);
}

// ── OTP: Send ─────────────────────────────────────────────
// POST /api/auth/send-otp   body: { phone }
router.post('/send-otp', async (req, res) => {
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ error: 'Phone number required' });

  const ph = cleanPhone(phone);
  if (!isValidIndianMobile(ph))
    return res.status(400).json({ error: 'Enter a valid +91 Indian mobile number (10 digits, starting with 6-9)' });

  try {
    let otp;
    try { otp = await issueOtp(ph); }
    catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not send OTP' }); }

    try {
      await sendOtpSMS(ph, otp);
    } catch (err) {
      console.error('MSG91 SMS error:', err.response?.data || err.message);
      return res.status(500).json({ error: 'SMS bhejne mein problem aayi. Thodi der baad try karo.' });
    }

    res.json({ message: 'OTP sent successfully', expires_in: 600 });
  } catch (err) {
    serverError(res, err, 'auth');
  }
});

// ── OTP: Verify & Login ────────────────────────────────────
// POST /api/auth/verify-otp  body: { phone, otp, name? }
router.post('/verify-otp', async (req, res) => {
  const { phone, otp, name } = req.body;
  if (!phone || !otp) return res.status(400).json({ error: 'Phone and OTP are required' });

  const ph = cleanPhone(phone);

  try {
    const bad = await checkOtp(ph, otp);
    if (bad) return res.status(bad.status).json({ error: bad.error });

    // Find or auto-create user
    let user = await User.findOne({ phone: ph }).lean();
    const isNew = !user;

    if (isNew) {
      const userName  = (typeof name === 'string' && name.trim().slice(0, 80)) || `User${ph.slice(-4)}`;
      const dummyEmail = `${ph}@otp.staydekho.com`;
      const dummyPass  = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
      const created = await User.create({ name: userName, email: dummyEmail, phone: ph, password: dummyPass });
      user = created.toObject();
      console.log(`✅ New user registered via OTP: ${userName} (+91-${ph})`);
    }

    const { password: _, token_version: __, ...safeUser } = user;
    res.json({ token: signToken(user), user: safeUser, is_new: isNew });
  } catch (err) {
    serverError(res, err, 'verify-otp');
  }
});

// ── Email / Password Login ─────────────────────────────────
// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password)
    return res.status(400).json({ error: 'Email and password are required' });

  const em = email.trim().toLowerCase().slice(0, 200);
  try {
    // Per-account AND per-IP lockout — 8 wrong passwords → 30 min lock.
    const left = Math.max(await isLocked(`login:${em}`), await isLocked(`login-ip:${req.ip}`));
    if (left) return res.status(429).json({ error: lockMsg(left) });

    const user = await User.findOne({ email: em }).lean();
    if (!user || !bcrypt.compareSync(password.slice(0, 200), user.password)) {
      const a = await recordFail(`login:${em}`,      { max: 8,  windowMs: 30 * 60e3, lockMs: 30 * 60e3 });
      const b = await recordFail(`login-ip:${req.ip}`, { max: 25, windowMs: 60 * 60e3, lockMs: 60 * 60e3 });
      const l = Math.max(a, b);
      return res.status(l ? 429 : 401).json({ error: l ? lockMsg(l) : 'Invalid email or password' });
    }
    await clearFails(`login:${em}`);

    const { password: _, token_version: __, ...safeUser } = user;
    res.json({ token: signToken(user), user: safeUser });
  } catch (err) {
    serverError(res, err, 'login');
  }
});

// ── Register ───────────────────────────────────────────────
// POST /api/auth/register
router.post('/register', async (req, res) => {
  const { name, email, phone, password } = req.body;
  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string' || !name.trim() || !email || !password)
    return res.status(400).json({ error: 'Name, email and password are required' });
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email.trim()))
    return res.status(400).json({ error: 'Enter a valid email address' });
  if (password.length < 8 || password.length > 200)
    return res.status(400).json({ error: 'Password must be at least 8 characters' });

  try {
    const exists = await User.findOne({ email: email.toLowerCase() }).lean();
    if (exists) return res.status(400).json({ error: 'Email already registered' });

    const hash = bcrypt.hashSync(password, 10);
    const created = await User.create({
      name: name.trim().slice(0, 80),
      email: email.trim().toLowerCase(),
      phone: normalizePhone(phone),
      password: hash,
    });

    const { password: _, token_version: __, ...safeUser } = created.toObject();
    res.status(201).json({ token: signToken(created), user: safeUser });
  } catch (err) {
    serverError(res, err, 'register');
  }
});

// ── Me ────────────────────────────────────────────────────
// GET /api/auth/me
router.get('/me', protect, async (req, res) => {
  try {
    const full = await User.findById(req.user.id).select('-password').lean();
    res.json({ user: full || req.user });
  } catch (err) {
    serverError(res, err, 'auth');
  }
});

// PUT /api/auth/me  — update profile
router.put('/me', protect, async (req, res) => {
  const { name, phone, avatar_url } = req.body;
  if ((name !== undefined && typeof name !== 'string') || (avatar_url !== undefined && typeof avatar_url !== 'string'))
    return res.status(400).json({ error: 'Invalid input' });
  if (avatar_url && !/^https:\/\//i.test(avatar_url))
    return res.status(400).json({ error: 'Invalid avatar URL' });
  try {
    const cleanedPhone = phone !== undefined ? normalizePhone(phone) : undefined;
    const updated = await User.findByIdAndUpdate(
      req.user.id,
      {
        name:       (name && name.trim().slice(0, 80)) || req.user.name,
        phone:      cleanedPhone !== undefined ? cleanedPhone : req.user.phone,
        avatar_url: avatar_url !== undefined ? avatar_url : (req.user.avatar_url || ''),
      },
      { new: true }
    ).select('-password').lean();
    res.json({ user: updated });
  } catch (err) {
    serverError(res, err, 'auth');
  }
});

// ── Google Client ID (public) ─────────────────────────
router.get('/google-client-id', (req, res) => {
  const id = process.env.GOOGLE_CLIENT_ID;
  if (!id || id.includes('your_google')) return res.json({ client_id: null });
  res.json({ client_id: id });
});

// ── Forgot Password: Send OTP ─────────────────────────
// POST /api/auth/forgot-password   body: { phone }
router.post('/forgot-password', async (req, res) => {
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ error: 'Phone number required' });
  const ph = cleanPhone(phone);
  if (!isValidIndianMobile(ph))
    return res.status(400).json({ error: 'Enter a valid +91 Indian mobile number (10 digits, starting with 6-9)' });

  try {
    const user = await User.findOne({ phone: ph }).lean();
    if (!user) return res.status(404).json({ error: 'No account found with this phone number' });

    let otp;
    try { otp = await issueOtp(ph); }
    catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not send OTP' }); }

    try {
      await sendOtpSMS(ph, otp);
    } catch (err) {
      console.error('Forgot password SMS error:', err.message);
      return res.status(500).json({ error: 'SMS send karne mein problem aayi.' });
    }

    res.json({ message: 'OTP sent', expires_in: 600 });
  } catch (err) {
    serverError(res, err, 'auth');
  }
});

// ── Reset Password ────────────────────────────────────
// POST /api/auth/reset-password   body: { phone, otp, password }
router.post('/reset-password', async (req, res) => {
  const { phone, otp, password } = req.body;
  if (!phone || !otp || !password)
    return res.status(400).json({ error: 'Phone, OTP aur new password required hain' });
  if (typeof password !== 'string' || password.length < 8 || password.length > 200)
    return res.status(400).json({ error: 'Password at least 8 characters ka hona chahiye' });

  const ph = cleanPhone(phone);

  try {
    const bad = await checkOtp(ph, otp);
    if (bad) return res.status(bad.status).json({ error: bad.error });

    const hash = bcrypt.hashSync(password, 10);
    // token_version bump → every existing login on this account is signed out
    await User.findOneAndUpdate({ phone: ph }, { password: hash, $inc: { token_version: 1 } });

    res.json({ message: 'Password successfully reset! Ab login karo.' });
  } catch (err) {
    serverError(res, err, 'auth');
  }
});

// ── Google OAuth ──────────────────────────────────────
// POST /api/auth/google   body: { credential }  (Google ID token)
router.post('/google', async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return res.status(501).json({ error: 'Google login not configured' });

  try {
    const { OAuth2Client } = require('google-auth-library');
    const client  = new OAuth2Client(clientId);
    const ticket  = await client.verifyIdToken({ idToken: req.body.credential, audience: clientId });
    const payload = ticket.getPayload();
    if (!payload?.email || payload.email_verified !== true)
      return res.status(401).json({ error: 'Google account email is not verified' });

    const email = payload.email.toLowerCase();
    const name  = payload.name || email.split('@')[0];

    let user = await User.findOne({ email }).lean();
    if (!user) {
      const dummyPass = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
      const created = await User.create({ name, email, phone: null, password: dummyPass });
      user = created.toObject();
    }

    const { password: _, token_version: __, ...safeUser } = user;
    res.json({ token: signToken(user), user: safeUser });
  } catch (err) {
    console.error('Google auth error:', err.message);
    res.status(401).json({ error: 'Google verification failed' });
  }
});

// ── MSG91 Widget: Verify Access Token ─────────────────
// POST /api/auth/verify-msg91-token   body: { access_token }
// MSG91 widget fires access_token on success — backend verifies it
// and finds/creates user. MSG91_AUTH_KEY is NEVER exposed to frontend.
router.post('/verify-msg91-token', async (req, res) => {
  const { access_token, name, email } = req.body;
  if (!access_token) return res.status(400).json({ error: 'Access token required' });

  try {
    const r = await axios.post('https://api.msg91.com/api/v5/widget/verifyAccessToken',
      { 'access-token': access_token },
      { headers: { authkey: process.env.MSG91_AUTH_KEY } }
    );

    if (r.data?.type !== 'success') {
      return res.status(401).json({ error: 'OTP verification failed. Please try again.' });
    }

    const mobile = r.data.message?.mobile || r.data.message || '';
    const ph = normalizePhone(String(mobile));
    if (!ph) return res.status(401).json({ error: 'Phone number not returned by OTP verification.' });

    let user = await User.findOne({ phone: ph }).lean();
    const isNew = !user;

    if (isNew) {
      // An email typed during phone-OTP signup is unverified — only use it if
      // nobody owns it yet, so it can never shadow/claim someone else's account.
      let cleanEmail = (typeof email === 'string' && email.trim().toLowerCase()) || null;
      if (cleanEmail && (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(cleanEmail) || await User.exists({ email: cleanEmail }))) cleanEmail = null;
      const finalEmail = cleanEmail || `${ph}@otp.staydekho.com`;
      const dummyPass  = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
      const userName   = (typeof name === 'string' && name.trim().slice(0, 80)) || `User${ph.slice(-4)}`;
      const created = await User.create({ name: userName, email: finalEmail, phone: ph, password: dummyPass });
      user = created.toObject();
      console.log(`✅ New user via MSG91 widget: +91-${ph}`);
    }

    const { password: _, token_version: __, ...safeUser } = user;
    res.json({ token: signToken(user), user: safeUser, is_new: isNew });
  } catch (err) {
    console.error('MSG91 verify error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
});

module.exports = router;
