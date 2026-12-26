const router   = require('express').Router();
const { serverError } = require('../utils/security');
const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const { User, Property, Booking, Review } = require('../db/models');
const { protect, adminOnly, teamOrAdmin, stripBookingMoney } = require('../middleware/auth');
const { withGuestIdCount } = require('../db/guestIds');
const { stayOf, text: addonText } = require('../services/addons');
const { notifyStaffNewBooking } = require('../services/notify');
const { blockCalendarForBooking, createCleaningTaskForCheckout } = require('../services/bookingAutomation');
const { notifyTeamNewBooking, notifyGuestBookingConfirmed } = require('../services/whatsapp');
const { bookingClash } = require('../services/stayQuote');

// All admin routes require auth; role/permission is checked per-route below
// so restricted 'team' accounts can be let into specific non-financial routes.
router.use(protect);

// GET /api/admin/stats
router.get('/stats', adminOnly, async (req, res) => {
  try {
    const now           = new Date();
    const startOfMonth  = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    // Actually-in-hand money:
    // direct/walkin → advance + balance (if collected)
    // OTA → net payout, but only once platform has transferred it (payout_received)
    const receivedExpr = {
      $cond: [
        { $in: [{ $ifNull: ['$platform', 'direct'] }, ['direct', 'walkin']] },
        { $add: [
            { $ifNull: ['$amount', 0] },
            { $cond: [{ $eq: ['$balance_paid', true] }, { $ifNull: ['$balance_amount', 0] }, 0] },
        ] },
        { $cond: [
            { $eq: ['$payout_received', true] },
            { $ifNull: ['$net_payout', { $ifNull: ['$total_amount', '$amount'] }] },
            0,
        ] },
      ],
    };

    const [
      totalProperties,
      activeProperties,
      totalBookings,
      confirmedBookings,
      pendingBookings,
      cancelledBookings,
      activeBookings,
      totalUsers,
      revenueAgg,
      monthRevenueAgg,
    ] = await Promise.all([
      Property.countDocuments(),
      Property.countDocuments({ status: 'Active' }),
      Booking.countDocuments(),
      Booking.countDocuments({ status: 'confirmed' }),
      Booking.countDocuments({ status: 'pending' }),
      Booking.countDocuments({ status: 'cancelled' }),
      Booking.countDocuments({ status: { $in: ['confirmed', 'checked_in'] } }),
      User.countDocuments({ role: 'user' }),
      Booking.aggregate([
        { $match: { status: { $in: ['confirmed', 'checked_in', 'checked_out'] } } },
        { $group: {
            _id: null,
            received: { $sum: receivedExpr },
            booked:   { $sum: { $ifNull: ['$total_amount', '$amount'] } },
        } },
      ]),
      Booking.aggregate([
        {
          $match: {
            status:     { $in: ['confirmed', 'checked_in', 'checked_out'] },
            created_at: { $gte: startOfMonth, $lt: startOfNextMonth },
          },
        },
        { $group: {
            _id: null,
            received: { $sum: receivedExpr },
            booked:   { $sum: { $ifNull: ['$total_amount', '$amount'] } },
        } },
      ]),
    ]);

    const totalRevenue     = revenueAgg[0]?.received || 0;
    const totalBookedValue = revenueAgg[0]?.booked   || 0;
    const monthRevenue     = monthRevenueAgg[0]?.received || 0;  // received from bookings MADE this month
    const monthBookedValue = monthRevenueAgg[0]?.booked   || 0;  // total value of bookings MADE this month

    // Stays this month: bookings where checkin falls in current month (regardless of when booked)
    const monthStr     = startOfMonth.toISOString().split('T')[0];
    const nextMonthStr = startOfNextMonth.toISOString().split('T')[0];
    const monthStaysAgg = await Booking.aggregate([
      {
        $match: {
          status:  { $in: ['confirmed', 'checked_in', 'checked_out'] },
          checkin: { $gte: monthStr, $lt: nextMonthStr },
        },
      },
      { $group: {
          _id: null,
          booked:   { $sum: { $ifNull: ['$total_amount', '$amount'] } },
          received: { $sum: receivedExpr },
      } },
    ]);
    const monthStaysBooked   = monthStaysAgg[0]?.booked   || 0;
    const monthStaysReceived = monthStaysAgg[0]?.received || 0;

    // Recent bookings
    const recentBookingsDocs = await Booking.find()
      .populate('user_id', 'name email')
      .populate('property_id', 'name')
      .sort({ created_at: -1 })
      .limit(10)
      .lean();

    const recentBookings = recentBookingsDocs.map(b => ({
      ...b,
      user_name:     b.user_id?.name,
      property_name: b.property_id?.name,
    }));

    // Property-wise revenue (booked value + received, non-cancelled)
    const propertyRevenue = await Booking.aggregate([
      { $match: { status: { $in: ['confirmed', 'checked_in', 'checked_out'] } } },
      { $group: {
          _id:      '$property_id',
          booked:   { $sum: { $ifNull: ['$total_amount', '$amount'] } },
          received: { $sum: receivedExpr },
          bookings: { $sum: 1 },
      } },
      { $lookup: { from: 'properties', localField: '_id', foreignField: '_id', as: 'prop' } },
      { $project: {
          _id: 0,
          property_id:   '$_id',
          property_name: { $ifNull: [{ $arrayElemAt: ['$prop.name', 0] }, 'Unknown'] },
          booked: 1, received: 1, bookings: 1,
      } },
      { $sort: { booked: -1 } },
    ]);

    // Owner payable: sab confirmed/checked_in/checked_out bookings — owner_paid flag is source of truth
    const ownerRows = await Booking.find({
      status: { $in: ['confirmed', 'checked_in', 'checked_out'] },
    }).select('total_amount amount addons_total nights platform net_payout owner_paid').lean();

    let ownerPending = 0, ownerPaidTotal = 0;
    for (const b of ownerRows) {
      const totalAmt = stayOf(b);
      const platform = b.platform || 'direct';
      const isDirect = platform === 'direct' || platform === 'walkin';
      let base;
      if (isDirect) {
        let g = 0.05;
        if ((totalAmt / (b.nights || 1)) / 1.05 > 7500) g = 0.18;
        base = Math.round(totalAmt / (1 + g));
      } else {
        base = b.net_payout != null ? b.net_payout : totalAmt;
      }
      const ownerShare = Math.round(base * 0.70);
      if (b.owner_paid) ownerPaidTotal += ownerShare; else ownerPending += ownerShare;
    }

    // Monthly revenue chart (last 6 months)
    const monthlyRevenue = await Booking.aggregate([
      { $match: { status: { $in: ['confirmed', 'checked_in', 'checked_out'] } } },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m', date: '$created_at' },
          },
          revenue:  { $sum: '$amount' },
          bookings: { $sum: 1 },
        },
      },
      { $sort: { _id: -1 } },
      { $limit: 6 },
      { $project: { _id: 0, month: '$_id', revenue: 1, bookings: 1 } },
    ]);

    res.json({
      stats: {
        totalProperties,
        activeProperties,
        totalBookings,
        confirmedBookings,
        pendingBookings,
        cancelledBookings,
        activeBookings,
        totalUsers,
        totalRevenue,
        totalBookedValue,
        monthRevenue,
        monthBookedValue,
        monthStaysBooked,
        monthStaysReceived,
        monthStr,
        ownerPending,
        ownerPaidTotal,
      },
      recentBookings,
      monthlyRevenue,
      propertyRevenue,
    });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/today  — today's check-ins and check-outs
router.get('/today', teamOrAdmin('bookings'), async (_req, res) => {
  try {
    // IST, not UTC — otherwise 12:00–5:30 AM shows yesterday's arrivals.
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().split('T')[0];

    const [checkinDocs, checkoutDocs] = await Promise.all([
      Booking.find({
        checkin: today,
        status:  { $in: ['pending', 'confirmed', 'checked_in'] },
      }).populate('property_id', 'name location').lean(),

      Booking.find({
        checkout: today,
        status:   { $in: ['confirmed', 'checked_in', 'checked_out'] },
      }).populate('property_id', 'name location').lean(),
    ]);

    const mapBooking = b => ({
      id:                b._id.toString(),
      guest_name:        b.guest_name,
      guest_phone:       b.guest_phone,
      checkin:           b.checkin,
      checkout:          b.checkout,
      guests:            b.guests,
      status:            b.status,
      property_id:       b.property_id?._id?.toString(),
      property_name:     b.property_id?.name,
      property_location: b.property_id?.location,
      guest_id_count:    withGuestIdCount(b).guest_id_count,
      addons_text:       addonText(b.addons),
    });

    res.json({
      date:     today,
      checkins:  checkinDocs.map(mapBooking),
      checkouts: checkoutDocs.map(mapBooking),
    });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/bookings  — filterable list (status, from, to)
router.get('/bookings', teamOrAdmin('bookings'), async (req, res) => {
  const { status, from, to } = req.query;
  try {
    const filter = {};
    if (status) filter.status  = status;
    if (from)   filter.checkin = { ...filter.checkin, $gte: from };
    if (to)     filter.checkin = { ...filter.checkin, $lte: to };

    const docs = await Booking.find(filter)
      .populate('user_id', 'name')
      .populate('property_id', 'name')
      .sort({ checkin: -1 })
      .lean();

    const bookings = stripBookingMoney(docs.map(b => ({
      ...withGuestIdCount(b),
      addons_text:   addonText(b.addons),
      user_name:     b.user_id?.name,
      property_name: b.property_id?.name,
    })), req.user.role);

    res.json({ bookings });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/bookings/:id/guest-ids — the govt ID photos staff captured at check-in.
// Cloudinary entries are `authenticated` assets, so each one gets a signed delivery URL here;
// the raw stored URL alone won't open.
router.get('/bookings/:id/guest-ids', teamOrAdmin('bookings'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: 'Booking not found' });
    const booking = await Booking.findById(req.params.id).select('guest_id_photos guest_name').lean();
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    let entries = [];
    try { entries = JSON.parse(booking.guest_id_photos || '[]'); } catch { entries = []; }
    if (!Array.isArray(entries)) entries = [];

    let cld = null;
    if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name') {
      cld = require('cloudinary').v2;
      cld.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
    }

    const photos = entries.map(e => {
      if (typeof e === 'string') return { url: e, at: null };
      const url = (e.public_id && cld)
        ? cld.url(e.public_id, { type: 'authenticated', sign_url: true, secure: true, resource_type: 'image' })
        : e.url;
      return { url, at: e.at || null };
    });

    res.json({ guest_name: booking.guest_name, photos });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/users
router.get('/users', adminOnly, async (req, res) => {
  try {
    const users = await User.aggregate([
      {
        $lookup: {
          from:         'bookings',
          localField:   '_id',
          foreignField: 'user_id',
          as:           'bookings_arr',
        },
      },
      {
        $addFields: {
          id:       { $toString: '$_id' },
          bookings: { $size: '$bookings_arr' },
          joined:   { $dateToString: { format: '%d %b %Y', date: '$created_at' } },
        },
      },
      {
        $project: { password: 0, bookings_arr: 0, __v: 0 },
      },
      { $sort: { created_at: -1 } },
    ]);

    res.json({ users });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/reviews — all reviews with user + property info
router.get('/reviews', teamOrAdmin('reviews'), async (req, res) => {
  try {
    const docs = await Review.find()
      .populate('user_id', 'name')
      .populate('property_id', 'name')
      .sort({ created_at: -1 })
      .lean();

    const reviews = docs.map(r => ({
      ...r,
      user_name:     r.user_id?.name,
      property_name: r.property_id?.name,
    }));

    res.json({ reviews });
  } catch (err) {
    serverError(res, err);
  }
});

// POST /api/admin/team — admin directly creates a team-access account
// (no self-signup needed, unlike a guest). Returns the password once so
// the admin can hand it to the person — it's never retrievable again.
router.post('/team', adminOnly, async (req, res) => {
  const { name, email, phone, password, permissions } = req.body;
  if (!name || !email || !password)
    return res.status(400).json({ error: 'name, email and password are required' });
  if (typeof password !== 'string' || password.length < 8)
    return res.status(400).json({ error: 'Password must be at least 8 characters' });

  const VALID_PERMS = ['bookings', 'properties', 'operations', 'reviews', 'reels', 'whatsapp', 'wa_guests', 'contacts'];
  try {
    const existing = await User.findOne({ email: email.toLowerCase().trim() });
    if (existing) return res.status(409).json({ error: 'A user with this email already exists — use Team Access on their row instead' });

    const hash = bcrypt.hashSync(password, 10);
    const user = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      phone: phone?.trim() || null,
      password: hash,
      role: 'team',
      permissions: Array.isArray(permissions) ? permissions.filter(p => VALID_PERMS.includes(p)) : [],
    });

    res.status(201).json({ id: user._id.toString(), email: user.email, message: 'Team account created' });
  } catch (err) {
    serverError(res, err);
  }
});

// PUT /api/admin/users/:id/role
// password is optional — pass it when promoting someone who originally signed
// up via phone/OTP, since those accounts carry a random dummy password only
// the system knows (they can never otherwise log in with email+password).
router.put('/users/:id/role', adminOnly, async (req, res) => {
  const { role, permissions, password } = req.body;
  if (!['user', 'admin', 'team'].includes(role))
    return res.status(400).json({ error: 'Role must be user, admin or team' });
  if (password && (typeof password !== 'string' || password.length < 8))
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (req.params.id === req.user.id)
    return res.status(400).json({ error: 'You cannot change your own role' });
  const VALID_PERMS = ['bookings', 'properties', 'operations', 'reviews', 'reels', 'whatsapp', 'wa_guests', 'contacts'];
  try {
    const update = { role };
    if (role === 'team') {
      update.permissions = Array.isArray(permissions) ? permissions.filter(p => VALID_PERMS.includes(p)) : [];
    } else {
      update.permissions = [];
    }
    if (password) update.password = bcrypt.hashSync(password, 10);
    // Any role/permission/password change signs that person out everywhere,
    // so a demoted team member can't keep using an old admin-level token.
    await User.findByIdAndUpdate(req.params.id, { ...update, $inc: { token_version: 1 } });
    res.json({ message: 'Role updated' });
  } catch (err) {
    serverError(res, err);
  }
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', adminOnly, async (req, res) => {
  if (req.params.id === req.user.id)
    return res.status(400).json({ error: 'Cannot delete yourself' });
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ message: 'User deleted' });
  } catch (err) {
    serverError(res, err);
  }
});

// GET /api/admin/booking-clash — live check while the Add Booking form is filled in
router.get('/booking-clash', adminOnly, async (req, res) => {
  const { property_id, checkin, checkout } = req.query, iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!mongoose.isValidObjectId(property_id) || !iso.test(checkin) || !iso.test(checkout)) return res.status(400).json({ error: 'property_id, checkin, checkout are required' });
  try { res.json({ clash: await bookingClash(property_id, checkin, checkout) }); } catch (err) { serverError(res, err); }
});

// POST /api/admin/booking  — admin manually creates a booking
const cleanBilling = b => {
  const s = (v, n) => String(v || '').trim().slice(0, n);
  const o = { name: s(b?.name, 120), gstin: s(b?.gstin, 20).toUpperCase().replace(/\s/g, ''), address: s(b?.address, 300) };
  return o.name || o.gstin || o.address ? o : undefined;
};

router.post('/booking', adminOnly, async (req, res) => {
  try {
    const { guest_name, guest_phone, guest_email, property_id, checkin, checkout, guests, amount, advance_amount, payment_method, notes, source, net_payout, remitted_tax, billing } = req.body;

    if (!guest_name || !property_id || !checkin || !checkout)
      return res.status(400).json({ error: 'guest_name, property_id, checkin, checkout are required' });

    const property = await Property.findById(property_id).lean();
    if (!property) return res.status(404).json({ error: 'Property not found' });

    const cin  = new Date(checkin);
    const cout = new Date(checkout);
    if (cout <= cin) return res.status(400).json({ error: 'Check-out must be after check-in' });
    const nights = Math.ceil((cout - cin) / (1000 * 60 * 60 * 24));

    const clash = await bookingClash(property_id, checkin, checkout);
    if (clash) return res.status(409).json({ error: clash, code: 'dates_taken' });

    const totalAmt   = amount ? parseInt(amount) : property.price * nights;
    const isPending  = payment_method === 'pending';
    const status     = isPending ? 'pending' : 'confirmed';

    // Advance: admin can specify; default = 30% of total (or full if payment_method=pending → 0)
    const advAmt     = isPending ? 0
      : (advance_amount != null && advance_amount !== '' ? parseInt(advance_amount) : Math.round(totalAmt * 0.3));
    const balAmt     = Math.max(0, totalAmt - advAmt);

    // WhatsApp, phone call, website and referral are all direct bookings to the books.
    const platform   = !source ? 'walkin' : Booking.schema.path('platform').enumValues.includes(source) ? source : 'direct';

    const bookingNo = (await Booking.countDocuments()) + 1;
    const booking = await Booking.create({
      booking_no:     bookingNo,
      user_id:        req.user.id,
      property_id,
      guest_name:     guest_name.trim(),
      guest_email:    guest_email?.trim() || '',
      guest_phone:    guest_phone ? String(guest_phone).replace(/\D/g, '').slice(-10) : '',
      checkin,
      checkout,
      guests:         guests || 1,
      nights,
      amount:         isPending ? totalAmt : advAmt,
      total_amount:   totalAmt,
      balance_amount: balAmt,
      balance_paid:   balAmt === 0 && !isPending,
      status,
      platform,
      notes:          notes || '',
      billing:        cleanBilling(billing),
      net_payout:     net_payout     ? Number(net_payout)   : null,
      remitted_tax:   remitted_tax   ? Number(remitted_tax) : 0,
    });

    // Run automation in background (don't await — don't block response)
    blockCalendarForBooking(booking.property_id, booking.checkin, booking.checkout).catch(e => console.error('blockCalendar error:', e.message));
    createCleaningTaskForCheckout(booking.property_id, booking.checkout).catch(e => console.error('cleaningTask error:', e.message));
    notifyTeamNewBooking(booking, property).catch(e => console.error('notifyTeam error:', e.message));
    notifyGuestBookingConfirmed(booking, property).catch(e => console.error('notifyGuest error:', e.message));

    res.status(201).json({ success: true, booking_id: booking._id.toString(), booking_no: bookingNo, status, nights, total_amount: totalAmt, advance_amount: advAmt, balance_amount: balAmt });
  } catch (err) {
    serverError(res, err);
  }
});

module.exports = router;
