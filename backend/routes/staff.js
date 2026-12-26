const router  = require('express').Router();
const { serverError } = require('../utils/security');
const jwt     = require('jsonwebtoken');
const bcrypt  = require('bcryptjs');
const crypto  = require('crypto');
const mongoose = require('mongoose');
const { Staff, StaffTask, CheckinToken, PropertySOP, StaffIssue, Booking, Property, DatePrice } = require('../db/models');
const { blockCalendarForBooking } = require('../services/bookingAutomation');
const { linkedStays } = require('../services/stayQuote');
const { protect, adminOnly, staffProtect, teamOrAdmin } = require('../middleware/auth');
const { notifyGuestRoomReady, notifyAdminGuestSigned, notifyAdminIssue } = require('../services/notify');

const FRONTEND_URL = process.env.FRONTEND_URL || 'https://staydekho.com';
const ADMIN_PHONE  = process.env.ADMIN_PHONE || '';

const { isLocked, recordFail, clearFails, lockMsg } = require('../utils/security');

function staffToken(id, tv = 0) {
  return jwt.sign({ id, type: 'staff', tv }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '30d' });
}

// A 4-digit PIN is only 10,000 combinations, so guessing must be throttled hard:
// 5 wrong → 15 min lock; 15 wrong in a day → 24 h lock (per phone AND per IP).
async function pinLockLeft(phone, ip) {
  return Math.max(await isLocked(`staff-pin:${phone}`), await isLocked(`staff-pin-day:${phone}`), await isLocked(`staff-pin-ip:${ip}`));
}
async function pinFail(phone, ip) {
  const a = await recordFail(`staff-pin:${phone}`,     { max: 5,  windowMs: 15 * 60e3, lockMs: 15 * 60e3 });
  const b = await recordFail(`staff-pin-day:${phone}`, { max: 15, windowMs: 24 * 3600e3, lockMs: 24 * 3600e3 });
  const c = await recordFail(`staff-pin-ip:${ip}`,     { max: 20, windowMs: 60 * 60e3, lockMs: 60 * 60e3 });
  return Math.max(a, b, c);
}

function today() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// Returns all assigned property ObjectIds for a staff member (deduped)
function staffPropIds(reqStaff) {
  const seen = new Set();
  const ids  = [];
  for (const raw of [reqStaff.property_id, ...(reqStaff.property_ids || [])]) {
    if (!raw) continue;
    const s = raw.toString();
    if (!seen.has(s)) { seen.add(s); ids.push(new mongoose.Types.ObjectId(s)); }
  }
  return ids;
}

// ── POST /api/staff/login ─────────────────────────────────
router.post('/login', async (req, res) => {
  try {
    const { phone, pin } = req.body;
    if (!phone || !pin) return res.status(400).json({ error: 'Phone and PIN required' });

    const clean = String(phone).replace(/\D/g, '').slice(-10);
    if (!/^\d{10}$/.test(clean) || !/^\d{4,8}$/.test(String(pin)))
      return res.status(401).json({ error: 'Incorrect phone or PIN' });

    const left = await pinLockLeft(clean, req.ip);
    if (left) return res.status(429).json({ error: lockMsg(left) });

    const staff = await Staff.findOne({ phone: clean })
      .populate('property_id', 'name location images')
      .populate('property_ids', 'name location images')
      .lean();

    if (!staff) {
      const l = await pinFail(clean, req.ip);
      return res.status(l ? 429 : 401).json({ error: l ? lockMsg(l) : 'Incorrect phone or PIN' });
    }

    // Support both bcrypt-hashed PINs and legacy plaintext (auto-upgrade on login)
    const isBcrypt = staff.pin?.startsWith('$2');
    const pinMatch = isBcrypt
      ? bcrypt.compareSync(String(pin), staff.pin)
      : staff.pin === String(pin);
    if (!pinMatch) {
      const l = await pinFail(clean, req.ip);
      return res.status(l ? 429 : 401).json({ error: l ? lockMsg(l) : 'Incorrect phone or PIN' });
    }
    await clearFails(`staff-pin:${clean}`);
    // Auto-upgrade plaintext PIN to bcrypt hash
    if (!isBcrypt) {
      Staff.findByIdAndUpdate(staff._id, { pin: bcrypt.hashSync(String(pin), 10) }).catch(() => {});
    }

    if (staff.status !== 'active')
      return res.status(403).json({ error: 'Account deactivated. Contact admin.' });

    res.json({
      token: staffToken(staff._id, staff.token_version || 0),
      staff: {
        id:         staff._id.toString(),
        name:       staff.name,
        phone:      staff.phone,
        role:       staff.role,
        property:   staff.property_id || null,
        properties: staff.property_ids || [],
      },
    });
  } catch (err) {
    serverError(res, err);
  }
});

// ── GET /api/staff/me ─────────────────────────────────────
router.get('/me', staffProtect, async (req, res) => {
  try {
    const staff = await Staff.findById(req.staff.id)
      .populate('property_id',  'name location images')
      .populate('property_ids', 'name location images')
      .lean();
    if (!staff) return res.status(404).json({ error: 'Staff not found' });
    const { pin: _pin, ...safe } = staff;
    res.json({ staff: { ...safe, id: staff._id.toString() } });
  } catch (err) {
    serverError(res, err);
  }
});

// ── GET /api/staff/dashboard ──────────────────────────────
router.get('/dashboard', staffProtect, async (req, res) => {
  try {
    const propIds  = staffPropIds(req.staff);
    const todayStr = today();
    const d        = new Date(); d.setDate(d.getDate() + 1);
    const tomorrowStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    if (!propIds.length) return res.json({ checkins: [], checkouts: [], tomorrow_checkins: [], staying: [], upcoming: [], tasks: [], issues: [] });

    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };
    const fields = 'guest_name guest_phone checkin checkout guests nights booking_no balance_amount balance_paid notes status property_id';

    const [checkins, checkouts, tomorrow_checkins, staying, upcoming, tasks, issues] = await Promise.all([
      Booking.find({ property_id: propFilter, checkin: todayStr, status: { $in: ['confirmed', 'pending'] } })
        .populate('property_id', 'name').select(fields).lean(),
      Booking.find({ property_id: propFilter, checkout: todayStr, status: { $in: ['confirmed', 'checked_in'] } })
        .populate('property_id', 'name').select(fields).lean(),
      Booking.find({ property_id: propFilter, checkin: tomorrowStr, status: { $in: ['confirmed', 'pending'] } })
        .populate('property_id', 'name').select(fields).lean(),
      Booking.find({ property_id: propFilter, checkin: { $lt: todayStr }, checkout: { $gt: todayStr }, status: 'checked_in' })
        .populate('property_id', 'name').select(fields).lean(),
      Booking.find({ property_id: propFilter, checkin: { $gt: todayStr }, status: { $in: ['confirmed', 'pending'] } })
        .populate('property_id', 'name').select(fields).sort({ checkin: 1 }).limit(10).lean(),
      StaffTask.find({ property_id: propFilter, status: { $ne: 'done' }, due_date: { $gte: todayStr } })
        .sort({ due_date: 1 }).limit(10).lean(),
      StaffIssue.find({ property_id: propFilter, status: 'open' })
        .sort({ created_at: -1 }).limit(5).lean(),
    ]);

    const flatB = b => ({ ...b, id: b._id.toString(), property_name: b.property_id?.name || '' });
    res.json({
      checkins:          checkins.map(flatB),
      checkouts:         checkouts.map(flatB),
      tomorrow_checkins: tomorrow_checkins.map(flatB),
      staying:           staying.map(flatB),
      upcoming:          upcoming.map(flatB),
      tasks:             tasks.map(t => ({ ...t, id: t._id.toString() })),
      issues:            issues.map(i => ({ ...i, id: i._id.toString() })),
    });
  } catch (err) {
    serverError(res, err);
  }
});

// ── GET /api/staff/tasks ──────────────────────────────────
router.get('/tasks', staffProtect, async (req, res) => {
  try {
    const propIds = staffPropIds(req.staff);
    if (!propIds.length) return res.json({ tasks: [] });

    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };
    const tasks = await StaffTask.find({ property_id: propFilter, status: { $ne: 'done' } })
      .populate('booking_id', 'guest_name checkin checkout')
      .sort({ due_date: 1 }).lean();

    res.json({ tasks: tasks.map(t => ({
      ...t,
      id:         t._id.toString(),
      guest_name: t.booking_id?.guest_name,
      checkin:    t.booking_id?.checkin,
      checkout:   t.booking_id?.checkout,
    })) });
  } catch (err) {
    serverError(res, err);
  }
});

// ── PUT /api/staff/tasks/:id/done ────────────────────────
router.put('/tasks/:id/done', staffProtect, async (req, res) => {
  try {
    const propIds = staffPropIds(req.staff);
    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };
    const task = await StaffTask.findOne({ _id: req.params.id, property_id: propFilter });
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const { notes, photos } = req.body;
    task.status       = 'done';
    task.notes        = notes || task.notes;
    task.photos       = JSON.stringify(photos || []);
    task.completed_at = new Date();
    await task.save();

    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

// ── POST /api/staff/room-ready ────────────────────────────
router.post('/room-ready', staffProtect, async (req, res) => {
  try {
    const { booking_id, photos } = req.body;
    if (!booking_id) return res.status(400).json({ error: 'booking_id required' });

    const propIds = staffPropIds(req.staff);
    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };
    const booking = await Booking.findOne({
      _id: booking_id,
      property_id: propFilter,
      status: { $in: ['confirmed', 'pending'] },
    }).populate('property_id', 'name').lean();

    if (!booking) return res.status(404).json({ error: 'Booking not found or not confirmed' });

    const token = crypto.randomBytes(16).toString('hex');
    const photosStr = JSON.stringify(photos || []);

    const bookingPropId = booking.property_id?._id || booking.property_id;
    await CheckinToken.findOneAndUpdate(
      { booking_id },
      { property_id: bookingPropId, token, room_photos: photosStr, ready_at: new Date(), ready_by_staff_id: req.staff.id },
      { upsert: true, new: true }
    );

    const row = await CheckinToken.findOne({ booking_id }).lean();
    const checkinLink = `${FRONTEND_URL}/checkin.html?token=${row.token}`;

    if (booking.guest_phone) {
      notifyGuestRoomReady(booking.guest_phone, booking.guest_name, checkinLink);
    }

    await StaffTask.updateMany(
      { booking_id, task_type: 'cleaning', status: { $ne: 'done' } },
      { status: 'done', completed_at: new Date() }
    );

    res.json({ success: true, checkin_link: checkinLink });
  } catch (err) {
    serverError(res, err);
  }
});

// ── POST /api/staff/guest-id ───────────────────────────────
// Staff captures photos of every guest's valid govt ID at check-in — saved on the booking itself,
// so it's in one place for any future requirement (no separate lookup needed).
// Each save ADDS to what's already there (a group's IDs often get captured in more than one go).
// Photos go to Cloudinary as `authenticated` assets — govt IDs shouldn't sit at a public URL,
// so viewing one later needs a signed URL built from the stored public_id.
const GUEST_ID_MAX_PER_SAVE = 30;

function uploadGuestIdToCloudinary(cld, dataUrl, bookingId) {
  return cld.uploader.upload(dataUrl, {
    folder: `staydekho/guest-ids/${bookingId}`,
    type: 'authenticated',
    resource_type: 'image',
  });
}

router.post('/guest-id', staffProtect, async (req, res) => {
  try {
    const { booking_id, photos } = req.body;
    if (!booking_id) return res.status(400).json({ error: 'booking_id required' });
    if (!Array.isArray(photos) || !photos.length) return res.status(400).json({ error: 'At least 1 ID photo required' });
    if (photos.length > GUEST_ID_MAX_PER_SAVE) return res.status(400).json({ error: `Max ${GUEST_ID_MAX_PER_SAVE} photos per save` });
    if (!photos.every(p => typeof p === 'string' && p.startsWith('data:image/'))) {
      return res.status(400).json({ error: 'Invalid photo data' });
    }

    const propIds = staffPropIds(req.staff);
    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };
    const booking = await Booking.findOne({ _id: booking_id, property_id: propFilter });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    let cld = null;
    if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name') {
      cld = require('cloudinary').v2;
      cld.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
    }

    const now = new Date();
    const added = [];
    for (let i = 0; i < photos.length; i += 4) {
      const batch = photos.slice(i, i + 4);
      const results = await Promise.all(batch.map(async (p) => {
        if (!cld) return { url: p, at: now, by: req.staff.id };
        const r = await uploadGuestIdToCloudinary(cld, p, booking._id.toString());
        return { url: r.secure_url, public_id: r.public_id, at: now, by: req.staff.id };
      }));
      added.push(...results);
    }

    let existing = [];
    try { existing = JSON.parse(booking.guest_id_photos || '[]'); } catch { existing = []; }
    if (!Array.isArray(existing)) existing = [];
    const all = existing.concat(added);

    booking.guest_id_photos = JSON.stringify(all);
    await booking.save();

    res.json({ success: true, added: added.length, total: all.length });
  } catch (err) {
    serverError(res, err);
  }
});

// ── GET /api/staff/sop ────────────────────────────────────
router.get('/sop', staffProtect, async (req, res) => {
  try {
    const sop = await PropertySOP.findOne({ property_id: req.staff.property_id }).lean();
    res.json({ sop_photo: sop?.sop_photo || null });
  } catch (err) {
    serverError(res, err);
  }
});

// ── POST /api/staff/issues ────────────────────────────────
router.post('/issues', staffProtect, async (req, res) => {
  try {
    const { title, description, photos } = req.body;
    if (!title) return res.status(400).json({ error: 'Issue title required' });

    const issue = await StaffIssue.create({
      staff_id:    req.staff.id,
      property_id: req.staff.property_id,
      title,
      description: description || '',
      photos:      JSON.stringify(photos || []),
    });

    const prop = await Property.findById(req.staff.property_id).select('name').lean();
    notifyAdminIssue(ADMIN_PHONE, req.staff.name, prop?.name || 'Property', title);

    res.json({ success: true, id: issue._id.toString() });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Admin: manage staff ───────────────────────────────────

router.get('/all', protect, adminOnly, async (req, res) => {
  try {
    const staff = await Staff.find()
      .populate('property_id', 'name')
      .populate('property_ids', 'name')
      .sort({ created_at: -1 }).lean();
    res.json({ staff: staff.map(s => {
      const { pin: _pin, ...safe } = s;
      return {
        ...safe,
        id:             s._id.toString(),
        property_name:  s.property_id?.name || null,
        property_names: (s.property_ids || []).map(p => p.name),
      };
    }) });
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/create', protect, adminOnly, async (req, res) => {
  try {
    const { name, phone, property_id, property_ids, role, pin } = req.body;
    if (!name || !phone || !pin) return res.status(400).json({ error: 'Name, phone and PIN required' });

    const clean = String(phone).replace(/\D/g, '').slice(-10);
    if (clean.length < 10) return res.status(400).json({ error: 'Enter valid 10-digit phone' });
    if (String(pin).length !== 4 || !/^\d{4}$/.test(String(pin)))
      return res.status(400).json({ error: 'PIN must be exactly 4 digits' });

    const allPropIds  = Array.isArray(property_ids) && property_ids.length ? property_ids : (property_id ? [property_id] : []);
    const primaryProp = allPropIds[0] || null;

    const staff = await Staff.create({
      name, phone: clean,
      property_id:  primaryProp,
      property_ids: allPropIds,
      role: role || 'caretaker',
      pin: bcrypt.hashSync(String(pin), 10),
    });
    res.json({ success: true, id: staff._id.toString() });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Phone already registered' });
    serverError(res, err);
  }
});

router.put('/update/:id', protect, adminOnly, async (req, res) => {
  try {
    const { name, phone, property_id, property_ids, role, pin, status } = req.body;
    const s = await Staff.findById(req.params.id);
    if (!s) return res.status(404).json({ error: 'Staff not found' });

    if (name)  s.name  = name;
    if (phone) s.phone = String(phone).replace(/\D/g, '').slice(-10);
    if (role)  s.role  = role;
    if (status) s.status = status;

    if (Array.isArray(property_ids)) {
      s.property_ids = property_ids;
      s.property_id  = property_ids[0] || null;
    } else if (property_id !== undefined) {
      s.property_id  = property_id || null;
    }

    if (pin) {
      if (!/^\d{4}$/.test(String(pin))) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });
      s.pin = bcrypt.hashSync(String(pin), 10);
      s.token_version = (s.token_version || 0) + 1;   // old PIN's sessions stop working
    }
    if (status === 'inactive') s.token_version = (s.token_version || 0) + 1;
    await s.save();

    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

router.delete('/delete/:id', protect, adminOnly, async (req, res) => {
  try {
    await Staff.findByIdAndUpdate(req.params.id, { status: 'inactive' });
    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Admin: tasks management ───────────────────────────────

router.post('/tasks/create', protect, teamOrAdmin('operations'), async (req, res) => {
  try {
    const { staff_id, property_id, booking_id, task_type, title, due_date } = req.body;
    if (!property_id || !title || !due_date) return res.status(400).json({ error: 'property_id, title and due_date required' });

    const task = await StaffTask.create({
      staff_id:    staff_id || null,
      property_id,
      booking_id:  booking_id || null,
      task_type:   task_type || 'cleaning',
      title,
      due_date,
    });
    res.json({ success: true, id: task._id.toString() });
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/tasks/all', protect, teamOrAdmin('operations'), async (req, res) => {
  try {
    const filter = {};
    if (req.query.property_id) filter.property_id = req.query.property_id;
    if (req.query.status)      filter.status       = req.query.status;

    const tasks = await StaffTask.find(filter)
      .populate('staff_id', 'name')
      .populate('property_id', 'name')
      .populate('booking_id', 'guest_name')
      .sort({ due_date: -1 }).limit(100).lean();

    res.json({ tasks: tasks.map(t => ({
      ...t,
      id:            t._id.toString(),
      staff_name:    t.staff_id?.name,
      property_name: t.property_id?.name,
      guest_name:    t.booking_id?.guest_name,
    })) });
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/issues/all', protect, adminOnly, async (req, res) => {
  try {
    const issues = await StaffIssue.find()
      .populate('staff_id', 'name')
      .populate('property_id', 'name')
      .sort({ created_at: -1 }).limit(50).lean();

    res.json({ issues: issues.map(i => ({
      ...i,
      id:            i._id.toString(),
      staff_name:    i.staff_id?.name,
      property_name: i.property_id?.name,
    })) });
  } catch (err) {
    serverError(res, err);
  }
});

router.put('/issues/:id/resolve', protect, adminOnly, async (req, res) => {
  try {
    await StaffIssue.findByIdAndUpdate(req.params.id, { status: 'resolved' });
    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/sop', protect, adminOnly, async (req, res) => {
  try {
    const { property_id, sop_photo } = req.body;
    if (!property_id || !sop_photo) return res.status(400).json({ error: 'property_id and sop_photo required' });

    await PropertySOP.findOneAndUpdate(
      { property_id },
      { sop_photo },
      { upsert: true, new: true }
    );
    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Admin: all sales bookings (with optional ?staff_id filter) ──
router.get('/sales-bookings', protect, adminOnly, async (req, res) => {
  try {
    const filter = { booked_by_staff_id: { $ne: null } };
    if (req.query.staff_id) filter.booked_by_staff_id = req.query.staff_id;

    const bookings = await Booking.find(filter)
      .populate('property_id', 'name')
      .sort({ created_at: -1 })
      .limit(200)
      .lean();

    res.json({
      bookings: bookings.map(b => ({
        id:                   b._id.toString(),
        booking_no:           b.booking_no,
        guest_name:           b.guest_name,
        guest_phone:          b.guest_phone,
        property_name:        b.property_id?.name || '—',
        checkin:              b.checkin,
        checkout:             b.checkout,
        guests:               b.guests,
        amount:               b.amount,
        total_amount:         b.total_amount,
        status:               b.status,
        created_at:           b.created_at,
        booked_by_staff_id:   b.booked_by_staff_id?.toString(),
        booked_by_name:       b.booked_by_name,
      })),
    });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Sales: property availability calendar ─────────────────
router.get('/availability/:property_id', staffProtect, async (req, res) => {
  try {
    const { property_id } = req.params;
    const { year, month } = req.query;

    const now       = new Date();
    const y         = parseInt(year)  || now.getFullYear();
    const m         = parseInt(month) || now.getMonth() + 1;
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate   = new Date(y, m, 0).toISOString().slice(0, 10); // last day of that month

    const [dpBlocked, bookings] = await Promise.all([
      DatePrice.find({ property_id, date: { $gte: startDate, $lte: endDate }, blocked: true }).select('date').lean(),
      Booking.find({
        property_id,
        status: { $in: ['confirmed', 'checked_in', 'pending'] },
        checkin:  { $lte: endDate },
        checkout: { $gte: startDate },
      }).select('checkin checkout').lean(),
    ]);

    const linked = await linkedStays([property_id], startDate);
    const blockedSet = new Set(dpBlocked.map(d => d.date));
    for (const b of [...bookings, ...linked.map(x => ({ checkin: x.start, checkout: x.end }))]) {
      const cin  = new Date(b.checkin);
      const cout = new Date(b.checkout);
      for (let d = new Date(cin); d < cout; d.setDate(d.getDate() + 1)) {
        blockedSet.add(d.toISOString().slice(0, 10));
      }
    }

    res.json({ blocked_dates: [...blockedSet] });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Sales: list all active properties ────────────────────
router.get('/properties', staffProtect, async (req, res) => {
  try {
    const props = await Property.find({ status: 'Active' }).select('name location').lean();
    res.json({ properties: props.map(p => ({ id: p._id.toString(), name: p.name, location: p.location })) });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Sales: create a booking ───────────────────────────────
router.post('/sales-booking', staffProtect, async (req, res) => {
  if (req.staff.role !== 'sales') return res.status(403).json({ error: 'Sales role required' });
  try {
    const { property_id, guest_name, guest_phone, guest_email, checkin, checkout, guests, total_amount, amount, balance_amount, payment_method, notes } = req.body;
    if (!property_id || !guest_name || !checkin || !checkout)
      return res.status(400).json({ error: 'property_id, guest_name, checkin, checkout are required' });

    if (checkin >= checkout) return res.status(400).json({ error: 'Check-out must be after check-in' });

    const property = await Property.findById(property_id).lean();
    if (!property) return res.status(404).json({ error: 'Property not found' });

    // Double-booking check
    const overlap = await Booking.findOne({
      property_id,
      status:   { $nin: ['cancelled', 'checked_out'] },
      checkin:  { $lt: checkout },
      checkout: { $gt: checkin },
    }).lean();
    if (overlap || (await linkedStays([property_id], checkin, checkout)).some(x => x.why === 'booked')) return res.status(409).json({ error: 'These dates are already booked for this property. Please check the calendar and choose different dates.' });

    const bookingNo  = (await Booking.countDocuments()) + 1;
    const nights     = Math.max(1, Math.round((new Date(checkout) - new Date(checkin)) / 86400000));
    const totalAmt   = parseFloat(total_amount)   || 0;
    const advanceAmt = parseFloat(amount)         || totalAmt;
    const balanceAmt = parseFloat(balance_amount) || Math.max(0, totalAmt - advanceAmt);

    const booking = await Booking.create({
      property_id,
      guest_name:         guest_name.trim(),
      guest_phone:        guest_phone?.trim() || '',
      guest_email:        guest_email?.trim() || '',
      checkin,
      checkout,
      guests:             parseInt(guests) || 1,
      nights,
      amount:             advanceAmt,
      total_amount:       totalAmt,
      balance_amount:     balanceAmt,
      payment_method:     payment_method || 'cash',
      notes:              notes?.trim() || '',
      status:             'confirmed',
      platform:           'direct',
      booking_no:         bookingNo,
      booked_by_staff_id: req.staff.id,
      booked_by_name:     req.staff.name,
    });

    blockCalendarForBooking(booking.property_id, booking.checkin, booking.checkout).catch(e => console.error('blockCalendar error:', e.message));

    res.json({ success: true, id: booking._id.toString(), booking_no: bookingNo });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Sales: my bookings list ───────────────────────────────
router.get('/my-bookings', staffProtect, async (req, res) => {
  if (req.staff.role !== 'sales') return res.status(403).json({ error: 'Sales role required' });
  try {
    const bookings = await Booking.find({ booked_by_staff_id: req.staff.id })
      .populate('property_id', 'name')
      .sort({ created_at: -1 })
      .limit(100)
      .lean();

    const now = new Date();
    res.json({
      bookings: bookings.map(b => ({
        id:            b._id.toString(),
        guest_name:    b.guest_name,
        guest_phone:   b.guest_phone,
        guest_email:   b.guest_email || '',
        property_name: b.property_id?.name || '—',
        property_id:   b.property_id?._id?.toString() || '',
        checkin:       b.checkin,
        checkout:      b.checkout,
        guests:        b.guests,
        nights:        b.nights,
        total_amount:  b.total_amount || 0,
        advance:       b.amount || 0,
        balance_amount:b.balance_amount || 0,
        payment_method:b.payment_method || 'cash',
        status:        b.status,
        booking_no:    b.booking_no,
        notes:         b.notes || '',
        created_at:    b.created_at,
      })),
    });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Sales: edit own booking ───────────────────────────────
router.put('/edit-booking/:id', staffProtect, async (req, res) => {
  if (req.staff.role !== 'sales') return res.status(403).json({ error: 'Sales role required' });
  try {
    const booking = await Booking.findOne({ _id: req.params.id, booked_by_staff_id: req.staff.id });
    if (!booking) return res.status(404).json({ error: 'Booking not found or not yours' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Cannot edit a cancelled booking' });

    const { guest_name, guest_phone, checkin, checkout, total_amount, advance, balance_amount, notes } = req.body;

    if (guest_name)           booking.guest_name   = guest_name.trim();
    if (guest_phone !== undefined) booking.guest_phone = (guest_phone || '').trim();
    if (notes     !== undefined) booking.notes       = (notes || '').trim();
    if (total_amount  !== undefined) booking.total_amount   = parseFloat(total_amount)   || 0;
    if (advance       !== undefined) booking.amount         = parseFloat(advance)         || 0;
    if (balance_amount !== undefined) booking.balance_amount = parseFloat(balance_amount) || 0;

    if (checkin && checkout) {
      if (checkin >= checkout) return res.status(400).json({ error: 'Check-out must be after check-in' });
      booking.checkin  = checkin;
      booking.checkout = checkout;
      booking.nights   = Math.max(1, Math.round((new Date(checkout) - new Date(checkin)) / 86400000));
    }

    await booking.save();
    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Listing Manager: get assigned properties list + one property detail ──
router.get('/my-listing', staffProtect, async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  const allIds = staffPropIds(req.staff);
  if (!allIds.length) return res.status(400).json({ error: 'No property assigned' });

  const allIdStrs = allIds.map(id => id.toString());
  const selectedId = req.query.property_id && allIdStrs.includes(req.query.property_id)
    ? req.query.property_id
    : allIdStrs[0];

  try {
    const [prop, allProps] = await Promise.all([
      Property.findById(selectedId).lean(),
      Property.find({ _id: { $in: allIds } }, 'name status').lean(),
    ]);
    if (!prop) return res.status(404).json({ error: 'Property not found' });
    res.json({
      property:       { ...prop, id: prop._id.toString() },
      all_properties: allProps.map(p => ({ id: p._id.toString(), name: p.name, status: p.status })),
    });
  } catch (err) { serverError(res, err); }
});

// ── Listing Manager: update property details ──────────────
router.put('/my-listing', staffProtect, async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  const allIds = staffPropIds(req.staff).map(id => id.toString());
  if (!allIds.length) return res.status(400).json({ error: 'No property assigned' });

  const propId = req.body.property_id && allIds.includes(req.body.property_id.toString())
    ? req.body.property_id
    : allIds[0];

  try {
    const ALLOWED = [
      'name', 'location', 'description', 'price', 'guests', 'beds', 'bathrooms',
      'checkin_time', 'checkout_time', 'amenities', 'rules', 'nearby_attractions',
      'map_url', 'property_types',
    ];
    const updates = {};
    for (const key of ALLOWED) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'Nothing to update' });
    const prop = await Property.findByIdAndUpdate(propId, { $set: updates }, { new: true, runValidators: true }).lean();
    if (!prop) return res.status(404).json({ error: 'Property not found' });
    res.json({ success: true, property: { ...prop, id: prop._id.toString() } });
  } catch (err) { serverError(res, err); }
});

// ── Listing Manager: add / remove photo (URL) ────────────
router.put('/my-listing/photos', staffProtect, async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  const allIds = staffPropIds(req.staff).map(id => id.toString());
  if (!allIds.length) return res.status(400).json({ error: 'No property assigned' });

  const propId = req.body.property_id && allIds.includes(req.body.property_id.toString())
    ? req.body.property_id
    : allIds[0];

  try {
    const { action, url } = req.body;
    if (!action || !url) return res.status(400).json({ error: 'action and url required' });

    const prop = await Property.findById(propId);
    if (!prop) return res.status(404).json({ error: 'Property not found' });

    let images = [];
    try { images = JSON.parse(prop.images || '[]'); } catch { images = []; }
    if (action === 'add')    { if (!images.includes(url)) images.push(url); }
    else if (action === 'remove') { images = images.filter(u => u !== url); }
    else return res.status(400).json({ error: 'action must be add or remove' });

    prop.images = JSON.stringify(images);
    await prop.save();
    const photos = JSON.parse(prop.images || '[]');
    res.json({ success: true, property: { ...(prop.toObject()), id: prop._id.toString(), photos } });
  } catch (err) { serverError(res, err); }
});

// ── Listing Manager: direct photo upload (file → Cloudinary) ─
const multer = require('multer');
const lmUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const ok = ['.jpg', '.jpeg', '.png', '.webp', '.avif'];
    const ext = require('path').extname(file.originalname).toLowerCase();
    ok.includes(ext) ? cb(null, true) : cb(new Error('Only image files allowed'));
  },
});
router.post('/my-listing/upload-photo', staffProtect, lmUpload.single('photo'), async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const allIds = staffPropIds(req.staff).map(id => id.toString());
  if (!allIds.length) return res.status(400).json({ error: 'No property assigned' });
  const propId = req.body.property_id && allIds.includes(req.body.property_id.toString())
    ? req.body.property_id
    : allIds[0];

  try {
    let url;
    try {
      const { v2: cld } = require('cloudinary');
      if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name') {
        cld.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
        url = await new Promise((resolve, reject) => {
          const stream = cld.uploader.upload_stream(
            { folder: 'staydekho/properties', resource_type: 'image',
              transformation: [{ width: 1400, height: 900, crop: 'limit', quality: 'auto:good', fetch_format: 'auto' }] },
            (err, result) => err ? reject(err) : resolve(result.secure_url)
          );
          stream.end(req.file.buffer);
        });
      }
    } catch(e) { /* Cloudinary not available */ }

    if (!url) {
      const fs   = require('fs');
      const path = require('path');
      const imgDir = path.join(__dirname, '..', 'uploads', 'images');
      if (!fs.existsSync(imgDir)) fs.mkdirSync(imgDir, { recursive: true });
      const ext  = require('path').extname(req.file.originalname).toLowerCase();
      const name = `lm_${Date.now()}_${Math.random().toString(36).slice(2,7)}${ext}`;
      fs.writeFileSync(path.join(imgDir, name), req.file.buffer);
      url = `${req.protocol}://${req.get('host')}/uploads/images/${name}`;
    }

    const prop = await Property.findById(propId);
    if (!prop) return res.status(404).json({ error: 'Property not found' });
    let images = [];
    try { images = JSON.parse(prop.images || '[]'); } catch { images = []; }
    images.push(url);
    prop.images = JSON.stringify(images);
    await prop.save();

    res.json({ success: true, url, property: { ...(prop.toObject()), id: prop._id.toString(), photos: images } });
  } catch (err) { res.status(500).json({ error: err.message || 'Upload failed' }); }
});

// ── Listing Manager: calendar — bookings + blocked dates ─────
router.get('/my-listing/calendar', staffProtect, async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  const allIds = staffPropIds(req.staff).map(id => id.toString());
  if (!allIds.length) return res.status(400).json({ error: 'No property assigned' });

  const propId    = req.query.property_id && allIds.includes(req.query.property_id) ? req.query.property_id : allIds[0];
  const month     = req.query.month || new Date().toISOString().slice(0, 7); // 'YYYY-MM'
  const monthStart = `${month}-01`;
  const nextMonth  = new Date(`${month}-01`);
  nextMonth.setMonth(nextMonth.getMonth() + 1);
  const monthEnd   = nextMonth.toISOString().slice(0, 10);

  try {
    const [bookings, datePrices] = await Promise.all([
      Booking.find({
        property_id: propId,
        status:      { $in: ['confirmed', 'checked_in', 'checked_out', 'pending'] },
        checkin:     { $lt: monthEnd },
        checkout:    { $gt: monthStart },
      }).select('guest_name checkin checkout status guests booking_no').lean(),
      DatePrice.find({
        property_id: propId,
        date:        { $gte: monthStart, $lt: monthEnd },
      }).select('date blocked note').lean(),
    ]);

    // Expand bookings into day map
    const dayMap = {}; // { 'YYYY-MM-DD': { type:'booked'|'blocked', ... } }
    for (const b of bookings) {
      const s = new Date(b.checkin), e = new Date(b.checkout);
      for (let d = new Date(s); d < e; d.setDate(d.getDate() + 1)) {
        const key = d.toISOString().slice(0, 10);
        if (key >= monthStart && key < monthEnd) {
          dayMap[key] = { type: 'booked', guest: b.guest_name, booking_no: b.booking_no, status: b.status, guests: b.guests };
        }
      }
    }
    for (const dp of datePrices) {
      if (dp.blocked && !dayMap[dp.date]) {
        dayMap[dp.date] = { type: 'blocked', note: dp.note || '' };
      }
    }

    res.json({ property_id: propId, month, days: dayMap });
  } catch (err) { serverError(res, err); }
});

// ── Listing Manager: block / unblock dates ────────────────────
router.post('/my-listing/block-dates', staffProtect, async (req, res) => {
  if (req.staff.role !== 'listing_manager') return res.status(403).json({ error: 'listing_manager role required' });
  const allIds = staffPropIds(req.staff).map(id => id.toString());
  const propId = req.body.property_id && allIds.includes(req.body.property_id.toString()) ? req.body.property_id : allIds[0];
  if (!propId) return res.status(400).json({ error: 'No property assigned' });

  const { dates, blocked, note } = req.body; // dates: ['YYYY-MM-DD', ...]
  if (!Array.isArray(dates) || !dates.length) return res.status(400).json({ error: 'dates array required' });

  try {
    for (const date of dates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      await DatePrice.findOneAndUpdate(
        { property_id: propId, date },
        { $set: { property_id: propId, date, blocked: !!blocked, note: note || '' } },
        { upsert: true, new: true }
      );
    }
    res.json({ success: true, updated: dates.length });
  } catch (err) { serverError(res, err); }
});

// ── Caretaker: mark booking checked_in / checked_out ────────
router.put('/booking/:id/status', staffProtect, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['checked_in', 'checked_out'].includes(status))
      return res.status(400).json({ error: 'Only checked_in or checked_out allowed' });

    const propIds = staffPropIds(req.staff);
    if (!propIds.length) return res.status(403).json({ error: 'No property assigned' });
    const propFilter = propIds.length === 1 ? propIds[0] : { $in: propIds };

    const booking = await Booking.findOne({ _id: req.params.id, property_id: propFilter });
    if (!booking) return res.status(404).json({ error: 'Booking not found or not your property' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Cannot update a cancelled booking' });

    booking.status = status;
    await booking.save();
    res.json({ success: true });
  } catch (err) {
    serverError(res, err);
  }
});

// ── Staff: change own PIN ────────────────────────────────────
router.put('/change-pin', staffProtect, async (req, res) => {
  try {
    const { current_pin, new_pin } = req.body;
    if (!current_pin || !new_pin) return res.status(400).json({ error: 'Both current and new PIN are required' });
    if (!/^\d{4}$/.test(String(new_pin))) return res.status(400).json({ error: 'New PIN must be exactly 4 digits' });

    const { Staff } = require('../db/models');
    const staff = await Staff.findById(req.staff.id);
    if (!staff) return res.status(404).json({ error: 'Staff not found' });

    const isBcrypt   = staff.pin?.startsWith('$2');
    const pinMatches = isBcrypt
      ? bcrypt.compareSync(String(current_pin), staff.pin)
      : staff.pin === String(current_pin);
    if (!pinMatches) {
      const l = await pinFail(staff.phone, req.ip);
      return res.status(l ? 429 : 400).json({ error: l ? lockMsg(l) : 'Current PIN is incorrect' });
    }

    staff.pin = bcrypt.hashSync(String(new_pin), 10);
    staff.token_version = (staff.token_version || 0) + 1;   // logs out every other device
    await staff.save();
    res.json({ success: true, token: staffToken(staff._id, staff.token_version) });
  } catch (err) {
    serverError(res, err);
  }
});

module.exports = router;
