// ╔══════════════════════════════════════════════════════╗
// ║  StayDekho — All Mongoose Models                    ║
// ╚══════════════════════════════════════════════════════╝
const mongoose = require('mongoose');
const { Schema } = mongoose;

// _id → id, __v remove karo JSON mein
const toJSON = {
  virtuals: true,
  transform: (_, ret) => { delete ret._id; delete ret.__v; return ret; },
};

// ── 1. User ────────────────────────────────────────────
const userSchema = new Schema({
  name:       { type: String, required: true },
  email:      { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone:      { type: String, default: null },
  password:   { type: String, required: true },
  role:       { type: String, default: 'user', enum: ['user', 'admin', 'team'] },
  // Only read when role === 'team' — which non-financial admin sections they can see.
  // Values: 'bookings' | 'properties' | 'operations' | 'reviews' | 'reels'
  permissions:{ type: [String], default: [] },
  avatar_url: { type: String, default: '' },
  // Bumped on password reset / "log out everywhere" — every JWT minted
  // before the bump stops working (see middleware/auth.js).
  token_version: { type: Number, default: 0 },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 2. Property ────────────────────────────────────────
const propertySchema = new Schema({
  name:           { type: String, required: true },
  location:       { type: String, required: true },
  price:          { type: Number, required: true },
  guests:         { type: Number, default: 10 },
  beds:           { type: Number, default: 4 },
  bathrooms:      { type: Number, default: 3 },
  description:    { type: String, default: '' },
  amenities:      { type: String, default: '' },
  images:         { type: String, default: '[]' },
  status:         { type: String, default: 'Active', enum: ['Active', 'Inactive'] },
  checkin_time:   { type: String, default: '12:00 PM (Noon)' },
  checkout_time:  { type: String, default: '11:00 AM' },
  rules:          { type: String, default: '[]' },
  addons:         { type: String, default: '[]' },
  map_url:        { type: String, default: '' },
  brochure_url:   { type: String, default: '' },
  ical_url:       { type: String, default: '' },
  ical_uid:       { type: String, default: '' },
  fomo_bookings:  { type: Number, default: null },
  fomo_viewers:   { type: Number, default: null },
  fomo_enabled:   { type: Boolean, default: true },
  property_types: { type: String, default: '[]' },
  lat:               { type: Number, default: null },
  lng:               { type: Number, default: null },
  nearby_attractions:{ type: String, default: '[]' },
  owner_name:        { type: String, default: '' },
  owner_phone:       { type: String, default: '' },   // WhatsApp notifications ke liye
  caretaker_name:    { type: String, default: '' },
  caretaker_phone:   { type: String, default: '' },   // WhatsApp notifications ke liye
  manager_name:      { type: String, default: '' },
  manager_phone:     { type: String, default: '' },   // WhatsApp notifications ke liye
  travel_guide_url:  { type: String, default: '' },   // Area guide PDF/link — checkin reminder mein jaata hai
  // Public URL /villas/<slug>. Set once and kept when the name changes, so
  // links and Google rankings don't break.
  slug:              { type: String, default: undefined, index: { unique: true, sparse: true } },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 3. Booking ─────────────────────────────────────────
const bookingSchema = new Schema({
  user_id:             { type: Schema.Types.ObjectId, ref: 'User', required: false, default: null },
  property_id:         { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  guest_name:          { type: String, required: true },
  guest_email:         { type: String, default: '' },
  guest_phone:         { type: String, default: '' },
  checkin:             { type: String, required: true },
  checkout:            { type: String, required: true },
  guests:              { type: Number, default: 1 },
  nights:              { type: Number, default: 1 },
  amount:              { type: Number, required: true },  // advance paid (30%)
  total_amount:        { type: Number, default: null },   // full booking price
  balance_amount:      { type: Number, default: null },   // remaining 70%
  addons:              { type: [{ _id: false, id: String, name: String, unit: String, price: Number, qty: Number, total: Number }], default: undefined },  // extras from the quote page (services/addons)
  addons_total:        { type: Number, default: 0 },      // part of total_amount that is extras, not stay
  balance_paid:        { type: Boolean, default: false }, // collected at check-in
  balance_paid_at:     { type: Date, default: null },     // when full payment completed
  booking_no:          { type: Number, default: null },   // short sequential number (SD-0001)
  payment_type:        { type: String, default: 'partial', enum: ['full', 'partial'] },
  status:              { type: String, default: 'pending', enum: ['pending', 'confirmed', 'cancelled', 'checked_in', 'checked_out'] },
  razorpay_order_id:   { type: String, default: null },
  razorpay_payment_id: { type: String, default: null },
  // ── Multi-channel (OTA) booking log fields ──
  platform:            { type: String, default: 'direct', enum: ['direct', 'airbnb', 'booking_com', 'agoda', 'mmt_goibibo', 'walkin'] },
  commission_pct:      { type: Number, default: 0 },   // platform commission % snapshot
  gst_on_commission_pct:{ type: Number, default: 0 },  // GST on commission %
  tds_pct:             { type: Number, default: 0 },   // TDS %
  net_payout:          { type: Number, default: null }, // we-received amount after commission/GST/TDS
  remitted_tax:        { type: Number, default: 0 },    // occupancy tax platform (Airbnb etc.) ne khud govt ko remit kiya — 70/30 split se bahar, pura StayDekho ke paas rehta hai (govt ko aage jama karne ke liye)
  payout_received:     { type: Boolean, default: false }, // OTA transferred payout to our bank
  payout_received_at:  { type: Date, default: null },
  owner_paid:          { type: Boolean, default: false }, // owner's 70% share transferred
  owner_paid_at:       { type: Date, default: null },
  billing:             { type: { _id: false, name: String, gstin: String, address: String }, default: undefined },  // company GST bill, printed on the invoice
  notes:               { type: String, default: '' },
  booked_by_staff_id:  { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
  booked_by_name:      { type: String, default: null },
  guest_id_photos:     { type: String, default: '[]' },  // JSON-string array of { url, public_id, at, by } — guests' govt IDs captured by staff at check-in (Cloudinary `authenticated` assets; older entries may be plain strings)
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

bookingSchema.index({ property_id: 1, checkin: 1 });
bookingSchema.index({ property_id: 1, status: 1 });
bookingSchema.index({ checkin: 1 });
bookingSchema.index({ status: 1, created_at: -1 });

// ── 4. Payment ─────────────────────────────────────────
const paymentSchema = new Schema({
  booking_id:          { type: Schema.Types.ObjectId, ref: 'Booking', required: true },
  razorpay_order_id:   { type: String, required: true },
  razorpay_payment_id: { type: String, default: null },
  razorpay_signature:  { type: String, default: null },
  amount:              { type: Number, required: true },
  currency:            { type: String, default: 'INR' },
  status:              { type: String, default: 'created', enum: ['created', 'captured', 'failed', 'refunded'] },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 5. OTP ─────────────────────────────────────────────
const otpSchema = new Schema({
  phone:      { type: String, required: true },
  otp:        { type: String, required: true },   // HMAC of the code, never the code itself
  expires_at: { type: Date, required: true },
  used:       { type: Boolean, default: false },
  attempts:   { type: Number, default: 0 },        // wrong guesses against THIS code
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 6. Review ──────────────────────────────────────────
const reviewSchema = new Schema({
  user_id:       { type: Schema.Types.ObjectId, ref: 'User', required: true },
  property_id:   { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  booking_id:    { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
  rating:        { type: Number, required: true, min: 1, max: 5 },
  text:          { type: String, default: '' },
  // Admin-created review extras
  guest_name:    { type: String, default: '' },   // custom name shown on homepage card
  image_url:     { type: String, default: '' },   // guest photo (card background)
  property_name: { type: String, default: '' },   // cached for display
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 7. GuestReel ───────────────────────────────────────
const guestReelSchema = new Schema({
  name:       { type: String, required: true },
  location:   { type: String, default: '' },
  stay:       { type: String, required: true },
  quote:      { type: String, default: '' },
  stars:      { type: Number, default: 5, min: 1, max: 5 },
  video_url:  { type: String, default: '' },
  poster_url: { type: String, default: '' },
  sort_order: { type: Number, default: 0 },
  active:     { type: Boolean, default: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 8. Wishlist ────────────────────────────────────────
const wishlistSchema = new Schema({
  user_id:     { type: Schema.Types.ObjectId, ref: 'User', required: true },
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });
wishlistSchema.index({ user_id: 1, property_id: 1 }, { unique: true });

// ── 9. Contact ─────────────────────────────────────────
const contactSchema = new Schema({
  name:    { type: String, required: true },
  email:   { type: String, required: true },
  phone:   { type: String, default: null },
  subject: { type: String, required: true },
  message: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 10. SiteSetting ────────────────────────────────────
const siteSettingSchema = new Schema({
  key:   { type: String, required: true, unique: true },
  value: { type: String, default: '' },
}, { toJSON });

// ── 11. IcalBlock ──────────────────────────────────────
const icalBlockSchema = new Schema({
  property_id:  { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  source:       { type: String, default: 'external' },
  external_uid: { type: String },
  summary:      { type: String, default: '' },
  start_date:   { type: String, required: true },
  end_date:     { type: String, required: true },
  synced_at:    { type: Date, default: Date.now },
}, { toJSON });
icalBlockSchema.index({ property_id: 1, external_uid: 1 }, { unique: true, sparse: true });

// ── 12. IcalSource ─────────────────────────────────────
const icalSourceSchema = new Schema({
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  url:         { type: String, required: true },
  label:       { type: String, default: '' },
  last_synced: { type: Date, default: null },
  last_error:  { type: String, default: null },
}, { toJSON });

// ── 13. TravelGuide ────────────────────────────────────
const travelGuideSchema = new Schema({
  slug:       { type: String, required: true, unique: true },
  city:       { type: String, required: true },
  title:      { type: String, required: true },
  summary:    { type: String, default: '' },
  body:       { type: String, default: '' },
  hero_image: { type: String, default: '' },
  published:  { type: Boolean, default: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 14. AddonRequest ───────────────────────────────────
const addonRequestSchema = new Schema({
  user_id:    { type: Schema.Types.ObjectId, ref: 'User', required: true },
  booking_id: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
  addon:      { type: String, required: true },
  note:       { type: String, default: '' },
  status:     { type: String, default: 'pending', enum: ['pending', 'confirmed', 'rejected'] },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 15. DatePrice ──────────────────────────────────────
const datePriceSchema = new Schema({
  property_id:  { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  date:         { type: String, required: true },
  price:        { type: Number, default: null },
  blocked:      { type: Boolean, default: false },
  note:         { type: String, default: '' },
  hike_pct:     { type: Number, default: 0 },   // % hike over base price (festival/weekend)
  holiday_note: { type: String, default: '' },  // National Holiday / Festival label
  targets:      { type: Object, default: {} },  // manual "Target We Receive" per platform — free-type, no formula (matches Excel template)
}, { toJSON });
datePriceSchema.index({ property_id: 1, date: 1 }, { unique: true });

// ── 16. BlogPost ───────────────────────────────────────
const blogPostSchema = new Schema({
  title:        { type: String, required: true },
  slug:         { type: String, required: true, unique: true },
  excerpt:      { type: String, default: '' },
  body:         { type: String, default: '' },
  category:     { type: String, default: 'General' },
  cover_image:  { type: String, default: '' },
  author:       { type: String, default: 'StayDekho Team' },
  published:    { type: Boolean, default: false },
  published_at: { type: Date, default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, toJSON });

// ── 17. Expense ────────────────────────────────────────
const expenseSchema = new Schema({
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', default: null },
  date:        { type: String, required: true },
  category:    { type: String, default: 'General' },
  description: { type: String, default: '' },
  amount:      { type: Number, required: true },
  paid_by:     { type: String, default: '' },
  notes:       { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 18. CleaningTask ───────────────────────────────────
const cleaningTaskSchema = new Schema({
  property_id:     { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  date:            { type: String, required: true },
  checkout_today:  { type: Boolean, default: false },
  status:          { type: String, default: 'pending', enum: ['pending', 'in_progress', 'done'] },
  cleaned_by:      { type: String, default: '' },
  notes:           { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });
cleaningTaskSchema.index({ property_id: 1, date: 1 }, { unique: true });

// ── 19. PlatformSetting ────────────────────────────────
// One doc per property_id (or null = global default). Stores commission/GST/TDS % per OTA platform.
const platformSettingSchema = new Schema({
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', default: null },
  platforms: {
    type: Object,
    default: () => ({
      airbnb:      { commission_pct: 15.5, gst_pct: 18, tds_pct: 0.1, discount_pct: 0 },
      booking_com: { commission_pct: 18,   gst_pct: 18, tds_pct: 0,   discount_pct: 0 },
      agoda:       { commission_pct: 18,   gst_pct: 18, tds_pct: 5,   discount_pct: 0 },
      mmt_goibibo: { commission_pct: 18,   gst_pct: 18, tds_pct: 5,   discount_pct: 0 },
      direct:      { commission_pct: 0,    gst_pct: 0,  tds_pct: 0,   markup_pct: 0 },
    }),
  },
  default_base_price: { type: Number, default: 4000 },
}, { toJSON });

// ── 20. Staff ─────────────────────────────────────────
const staffSchema = new Schema({
  name:        { type: String, required: true },
  phone:       { type: String, required: true, unique: true },
  pin:         { type: String, required: true },
  property_id:  { type: Schema.Types.ObjectId, ref: 'Property', default: null },  // legacy single
  property_ids: [{ type: Schema.Types.ObjectId, ref: 'Property' }],              // multi-property
  role:         { type: String, default: 'caretaker', enum: ['caretaker', 'housekeeping', 'manager', 'security', 'cook', 'sales', 'listing_manager'] },
  status:      { type: String, default: 'active', enum: ['active', 'inactive'] },
  token_version: { type: Number, default: 0 },  // bumped on PIN change → old logins die
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 21. StaffTask ─────────────────────────────────────
const staffTaskSchema = new Schema({
  staff_id:     { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
  property_id:  { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  booking_id:   { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
  task_type:    { type: String, default: 'cleaning', enum: ['cleaning', 'maintenance', 'setup', 'other'] },
  title:        { type: String, required: true },
  notes:        { type: String, default: '' },
  photos:       { type: String, default: '[]' },
  status:       { type: String, default: 'pending', enum: ['pending', 'in_progress', 'done'] },
  due_date:     { type: String, required: true },
  completed_at: { type: Date, default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 22. CheckinToken ──────────────────────────────────
const checkinTokenSchema = new Schema({
  booking_id:        { type: Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
  property_id:       { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  token:             { type: String, required: true, unique: true },
  room_photos:       { type: String, default: '[]' },
  guest_signed_name: { type: String, default: null },
  signed_at:         { type: Date, default: null },
  ready_at:          { type: Date, default: null },
  ready_by_staff_id: { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 23. PropertySOP ───────────────────────────────────
const propertySopSchema = new Schema({
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', required: true, unique: true },
  sop_photo:   { type: String, default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, toJSON });

// ── 24. StaffIssue ────────────────────────────────────
const staffIssueSchema = new Schema({
  staff_id:    { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
  property_id: { type: Schema.Types.ObjectId, ref: 'Property', required: true },
  title:       { type: String, required: true },
  description: { type: String, default: '' },
  photos:      { type: String, default: '[]' },
  status:      { type: String, default: 'open', enum: ['open', 'resolved'] },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 25. WhatsAppLead — one chat per (contact, business number) ──
// 'leads' = sales number (Interakt today), 'guests' = booking/notification
// number (Meta). The 24h window is per business number, so a guest writing to
// both gets two separate chats.
const whatsappLeadSchema = new Schema({
  phone:          { type: String, required: true },  // digits only, jaise 919876543210
  line:           { type: String, default: 'leads', enum: ['leads', 'guests'] },
  name:           { type: String, default: '' },
  last_message:   { type: String, default: '' },
  last_direction: { type: String, default: 'inbound', enum: ['inbound', 'outbound'] },
  unread:         { type: Boolean, default: true },
  last_msg_at:    { type: Date, default: Date.now },
  // 24h customer-service window is measured from the guest's last message,
  // not ours — free-form replies only work while now < last_inbound_at + 24h.
  last_inbound_at: { type: Date, default: null },
  status:         { type: String, default: 'new', enum: ['new', 'contacted', 'quoted', 'converted', 'lost'] },
  notes:          { type: String, default: '' },
  assigned_to:    { type: String, default: '' },  // display name of assignee
  assigned_to_id: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  // When it was last given to someone. Set = never auto-assigned again, even
  // if handed back (services/waAutoAssign). assign_auto = by the rotation.
  assign_at:      { type: Date, default: null },
  assign_auto:    { type: Boolean, default: false },
  // Moving on when the member doesn't answer. watch = still waiting for the
  // first human reply after an automatic assignment.
  assign_watch:   { type: Boolean, default: false },
  assign_moves:   { type: Number, default: 0 },
  assign_alerted: { type: Boolean, default: false },
  assign_missed:  { type: [{ _id: false, id: String, name: String, at: Date }], default: [] },
  // Response tracking — awaiting_since is set on a guest message and cleared
  // by our reply, so "needs reply" and wait time are a single field lookup.
  first_inbound_at: { type: Date, default: null },
  first_reply_at:   { type: Date, default: null },
  awaiting_since:   { type: Date, default: null },
  msgs_in:          { type: Number, default: 0 },
  msgs_out:         { type: Number, default: 0 },
  // Buying signals picked out of the guest's messages (services/waLeadScore).
  signals: {
    dates:     { type: Boolean, default: false },
    price:     { type: Boolean, default: false },
    intent:    { type: Boolean, default: false },
    objection: { type: Boolean, default: false },
  },
  trip_text:   { type: String, default: '' },   // "25-27 Dec" as the guest wrote it
  travel_date: { type: Date, default: null },
  guests:      { type: Number, default: null },
  budget:      { type: Number, default: null },
  quote_amount: { type: Number, default: null },  // admin-only (stripped for team)
  lost_reason:  { type: String, default: '' },
  follow_up_at:       { type: Date, default: null },
  follow_up_note:     { type: String, default: '' },
  follow_up_notified: { type: Boolean, default: false },
  auto_replied_at:    { type: Date, default: null },
  // Which provider/number this contact last wrote in on, so a reply goes
  // out from the same business number they messaged.
  channel:           { type: String, default: '', enum: ['', 'interakt', 'meta'] },
  business_phone_id: { type: String, default: '' },
  last_campaign:     { id: { type: Schema.Types.ObjectId, default: null }, name: String, at: Date },
  // Where the lead came from (services/waSource). web = came through our website.
  source: { key: { type: String, default: '' }, web: { type: Boolean, default: false }, detail: { type: String, default: '' }, by: { type: String, default: '' }, at: Date },
  // Quote prepared from the chat (services/waAutoQuote). key = dates|guests.
  aq: {
    seen_at: { type: Date, default: null },
    key: { type: String, default: '' }, checkin: String, checkout: String, guests: Number, adults: Number, kids: Number,
    villas: { type: [{ _id: false, id: String, name: String, total: Number }], default: [] },
    free: Number, at: Date, dismissed: { type: Boolean, default: false },
  },
  // AI auto-reply state. seen_at = the guest message the worker already handled.
  ai: {
    seen_at:    { type: Date, default: null },
    handoff_at: { type: Date, default: null },
    handoff_reason: { type: String, default: '' },
    draft:      { type: String, default: '' },   // test mode: what the AI would have sent
    draft_at:   { type: Date, default: null },
  },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });
whatsappLeadSchema.index({ phone: 1, line: 1 }, { unique: true });

// ── CRM contact — only what the team types in by hand. Stays, spend, chats
// etc. are derived live from Booking / WhatsAppLead / User (services/crm.js),
// so this never goes stale. key = last 10 digits of the phone number.
const crmContactSchema = new Schema({
  key:         { type: String, required: true, unique: true },
  name:        { type: String, default: '' },
  email:       { type: String, default: '' },
  city:        { type: String, default: '' },
  birthday:    { type: String, default: '' },   // YYYY-MM-DD (year may be a placeholder)
  anniversary: { type: String, default: '' },
  tags:        { type: [String], default: [] },
  notes:       { type: String, default: '' },
  no_promo:    { type: Boolean, default: false }, // never include in broadcasts (Phase 3)
  updated_by:  { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, toJSON });

// Saved Contacts filter ("Dec 2025 guests") — reused by Phase 3 broadcasts.
const crmSegmentSchema = new Schema({
  name:       { type: String, required: true },
  filters:    { type: Schema.Types.Mixed, default: {} },
  created_by: { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, toJSON });

// ── Broadcast campaign (Phase 3B). Recipients are snapshotted when the admin
// confirms, so exactly the confirmed people get it, even if scheduled later.
const waCampaignSchema = new Schema({
  name:        { type: String, required: true },
  status:      { type: String, default: 'draft', enum: ['draft', 'scheduled', 'sending', 'paused', 'done', 'cancelled'] },
  provider:    { type: String, required: true, enum: ['interakt', 'meta'] },
  line:        { type: String, default: 'leads', enum: ['leads', 'guests'] },
  template:    { id: String, name: String, language: String, category: String, body: String, vars: Number },
  mapping:     { type: Schema.Types.Mixed, default: [] },
  audience:    { segment_id: String, name: String, filters: { type: Schema.Types.Mixed, default: {} } },
  skip_recent: { type: Boolean, default: true },
  rate:        { type: Number, default: 0 },        // ₹ per message, admin-entered estimate
  tested_at:   { type: Date, default: null },
  test_phone:  { type: String, default: '' },
  scheduled_at: { type: Date, default: null },
  started_at:  { type: Date, default: null },
  finished_at: { type: Date, default: null },
  total:       { type: Number, default: 0 },
  skipped:     { type: Schema.Types.Mixed, default: {} },
  fail_streak: { type: Number, default: 0 },
  pause_reason: { type: String, default: '' },
  created_by:  { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, toJSON });

const waCampaignRecipientSchema = new Schema({
  campaign_id: { type: Schema.Types.ObjectId, ref: 'WACampaign', required: true },
  key:         { type: String, default: '' },
  phone:       { type: String, required: true },
  name:        { type: String, default: '' },
  params:      { type: [String], default: [] },
  provider:    { type: String, default: '' },
  status:      { type: String, default: 'queued', enum: ['queued', 'sending', 'sent', 'failed', 'cancelled'] },
  claimed_at:  { type: Date, default: null },
  sent_at:     { type: Date, default: null },
  replied_at:  { type: Date, default: null },
  message_id:  { type: Schema.Types.ObjectId, default: null },
  error:       { type: String, default: '' },
}, { toJSON });
waCampaignRecipientSchema.index({ campaign_id: 1, phone: 1 }, { unique: true });
waCampaignRecipientSchema.index({ campaign_id: 1, status: 1 });
waCampaignRecipientSchema.index({ phone: 1, sent_at: -1 });

// One row per automated send attempt. (automation, ref) is unique, so a journey
// can never message the same booking/lead twice even if two runs overlap.
const waAutoLogSchema = new Schema({
  automation: { type: String, required: true },
  ref:        { type: String, required: true },
  phone:      { type: String, default: '' },
  name:       { type: String, default: '' },
  status:     { type: String, default: 'sending', enum: ['sending', 'sent', 'failed', 'skipped'] },
  reason:     { type: String, default: '' },
  message_id: { type: Schema.Types.ObjectId, default: null },
  at:         { type: Date, default: Date.now },
}, { toJSON });
waAutoLogSchema.index({ automation: 1, ref: 1 }, { unique: true });
waAutoLogSchema.index({ phone: 1, at: -1 });
waAutoLogSchema.index({ at: -1 });

// Razorpay payment links sent from the WhatsApp inbox.
const waPayLinkSchema = new Schema({
  lead_id:     { type: Schema.Types.ObjectId, ref: 'WhatsAppLead', index: true },
  booking_id:  { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
  rzp_id:      { type: String, unique: true },
  short_url:   String,
  amount:      Number,              // rupees
  amount_paid: { type: Number, default: 0 },
  description: String,
  status:      { type: String, default: 'created' },  // created|partially_paid|paid|expired|cancelled
  payment_id:  String,
  expire_at:   Date,
  paid_at:     Date,
  created_by:  String,
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// One row per villa quoted from the WhatsApp inbox (services/waQuote.js).
const waQuoteSchema = new Schema({
  lead_id:       { type: Schema.Types.ObjectId, ref: 'WhatsAppLead', index: true },
  property_id:   { type: Schema.Types.ObjectId, ref: 'Property' },
  property_name: String,
  checkin:       String,
  checkout:      String,
  nights:        Number,
  guests:        Number,
  total:         Number,              // rupees, GST included, after discount
  discount:      { type: Number, default: 0 },
  sent:          { type: Boolean, default: true },
  by:            String,
  by_id:         { type: Schema.Types.ObjectId, default: null },
  link_id:       { type: Schema.Types.ObjectId, ref: 'WAQuoteLink', default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// The page behind the link in a quote message (services/quoteLink.js).
const waQuoteLinkSchema = new Schema({
  token:      { type: String, required: true, unique: true },
  lead_id:    { type: Schema.Types.ObjectId, ref: 'WhatsAppLead', index: true },
  reply_to:   String,                 // our WhatsApp number the guest answers on
  checkin:    String,
  checkout:   String,
  nights:     Number,
  guests:     Number,
  items:      [{ _id: false, property_id: { type: Schema.Types.ObjectId, ref: 'Property' }, name: String, total: Number, discount: { type: Number, default: 0 } }],
  by:         String,
  expires_at: Date,
  opened_at:  { type: Date, default: null },
  last_opened_at: { type: Date, default: null },
  opens:      { type: Number, default: 0 },
  sent_at:    { type: Date, default: null },   // when the link message reached the chat
  alerted_at: { type: Date, default: null },   // last "guest is looking" push
  booking_id:         { type: Schema.Types.ObjectId, ref: 'Booking', default: null },   // advance paid on the page
  booked_property_id: { type: Schema.Types.ObjectId, default: null },
  paid_at:     { type: Date, default: null },
  refunded_at: { type: Date, default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: false } });

// One row per Claude API call, for the monthly spend limit and the AI log.
const waAiUsageSchema = new Schema({
  kind:     { type: String, required: true },  // suggest | extract | summary | auto | auto_test | compare | teach
  model:    { type: String, default: '' },
  lead_id:  { type: Schema.Types.ObjectId, default: null },
  by:       { type: String, default: '' },
  input_tokens:  { type: Number, default: 0 },
  output_tokens: { type: Number, default: 0 },
  cache_read:    { type: Number, default: 0 },
  cache_write:   { type: Number, default: 0 },
  cost_usd:      { type: Number, default: 0 },
  action:   { type: String, default: '' },
  text:     { type: String, default: '' },
  at:       { type: Date, default: Date.now },
}, { toJSON });
waAiUsageSchema.index({ at: -1 });

// ── 26. WhatsAppMessage — ek contact ki poori chat + outbound notifications ──
const WA_MSG_TYPES = ['', 'text', 'image', 'video', 'audio', 'document', 'location', 'sticker',
  'contacts', 'template', 'interactive', 'button', 'reaction', 'unknown'];
const whatsappMessageSchema = new Schema({
  // Null for notifications sent to someone who has never chatted with us
  // (owners/caretakers) — those are still logged so delivery failures show up.
  lead_id:    { type: Schema.Types.ObjectId, ref: 'WhatsAppLead', default: null, index: true },
  to_phone:   { type: String, default: '' },
  direction:  { type: String, required: true, enum: ['inbound', 'outbound'] },
  kind:       { type: String, default: 'chat', enum: ['chat', 'notification', 'broadcast'] },
  campaign_id: { type: Schema.Types.ObjectId, ref: 'WACampaign', default: null },
  type:       { type: String, default: 'text', enum: WA_MSG_TYPES },
  text:       { type: String, default: '' },
  media_url:  { type: String, default: '' },
  media_id:   { type: String, default: '' },   // Meta media id — needs a token to download
  media_mime: { type: String, default: '' },
  media_filename: { type: String, default: '' },
  media_type: { type: String, default: '', enum: ['', 'image', 'video', 'audio', 'document', 'sticker'] },
  location:   { lat: Number, lng: Number, name: String, address: String },
  reply_to:   { type: String, default: '' },  // wa_message_id this message quotes
  template_name:   { type: String, default: '' },
  template_params: { type: [String], default: undefined },
  sender:     { type: String, default: '' },   // 'guest' | admin user name | 'system' | 'interakt-app'
  provider:   { type: String, default: '', enum: ['', 'interakt', 'meta'] },
  wa_message_id: { type: String, default: '' },
  status:     { type: String, default: 'received', enum: ['received', 'pending', 'sent', 'delivered', 'read', 'failed'] },
  sent_at:      { type: Date, default: null },
  delivered_at: { type: Date, default: null },
  read_at:      { type: Date, default: null },
  failed_at:    { type: Date, default: null },
  error:        { code: String, title: String, detail: String },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });
whatsappMessageSchema.index({ wa_message_id: 1 }, { partialFilterExpression: { wa_message_id: { $type: 'string', $gt: '' } } });
whatsappMessageSchema.index({ lead_id: 1, created_at: 1 });
whatsappMessageSchema.index({ campaign_id: 1 }, { partialFilterExpression: { campaign_id: { $type: 'objectId' } } });

// ── 27. WAQuickReply — "/price" style canned replies, managed in admin ──
const waQuickReplySchema = new Schema({
  shortcut: { type: String, required: true, unique: true },  // without the slash
  title:    { type: String, default: '' },
  text:     { type: String, required: true },
  sort:     { type: Number, default: 0 },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

// ── 28. WAPushSub — browser push subscriptions for new-message alerts ──
const waPushSubSchema = new Schema({
  user_id:  { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  endpoint: { type: String, required: true, unique: true },
  keys:     { p256dh: String, auth: String },
  ua:       { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: false }, toJSON });

module.exports = {
  User:         mongoose.model('User',         userSchema),
  Property:     mongoose.model('Property',     propertySchema),
  Booking:      mongoose.model('Booking',      bookingSchema),
  Payment:      mongoose.model('Payment',      paymentSchema),
  OTP:          mongoose.model('OTP',          otpSchema),
  Review:       mongoose.model('Review',       reviewSchema),
  GuestReel:    mongoose.model('GuestReel',    guestReelSchema),
  Wishlist:     mongoose.model('Wishlist',     wishlistSchema),
  Contact:      mongoose.model('Contact',      contactSchema),
  SiteSetting:  mongoose.model('SiteSetting',  siteSettingSchema),
  IcalBlock:    mongoose.model('IcalBlock',    icalBlockSchema),
  IcalSource:   mongoose.model('IcalSource',   icalSourceSchema),
  TravelGuide:  mongoose.model('TravelGuide',  travelGuideSchema),
  AddonRequest: mongoose.model('AddonRequest', addonRequestSchema),
  DatePrice:    mongoose.model('DatePrice',    datePriceSchema),
  BlogPost:     mongoose.model('BlogPost',     blogPostSchema),
  Expense:         mongoose.model('Expense',         expenseSchema),
  CleaningTask:    mongoose.model('CleaningTask',    cleaningTaskSchema),
  PlatformSetting: mongoose.model('PlatformSetting', platformSettingSchema),
  Staff:           mongoose.model('Staff',           staffSchema),
  StaffTask:       mongoose.model('StaffTask',       staffTaskSchema),
  CheckinToken:    mongoose.model('CheckinToken',    checkinTokenSchema),
  PropertySOP:     mongoose.model('PropertySOP',     propertySopSchema),
  StaffIssue:      mongoose.model('StaffIssue',      staffIssueSchema),
  WhatsAppLead:    mongoose.model('WhatsAppLead',    whatsappLeadSchema),
  WhatsAppMessage: mongoose.model('WhatsAppMessage', whatsappMessageSchema),
  WAQuickReply:    mongoose.model('WAQuickReply',    waQuickReplySchema),
  WAPushSub:       mongoose.model('WAPushSub',       waPushSubSchema),
  CrmContact:      mongoose.model('CrmContact',      crmContactSchema),
  CrmSegment:      mongoose.model('CrmSegment',      crmSegmentSchema),
  WACampaign:      mongoose.model('WACampaign',      waCampaignSchema),
  WAAutoLog:       mongoose.model('WAAutoLog',       waAutoLogSchema),
  WAAIUsage:       mongoose.model('WAAIUsage',       waAiUsageSchema),
  WAQuote:         mongoose.model('WAQuote',         waQuoteSchema),
  WAQuoteLink:     mongoose.model('WAQuoteLink',     waQuoteLinkSchema),
  WAPayLink:       mongoose.model('WAPayLink',       waPayLinkSchema),
  WACampaignRecipient: mongoose.model('WACampaignRecipient', waCampaignRecipientSchema),
};
