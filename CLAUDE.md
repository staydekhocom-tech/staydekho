# StayDekho Website — Project Context

Group-stay villa/homestay booking platform, Udaipur, Rajasthan. Read this file at the start of any new session so you don't have to re-derive it from chat history.

## Architecture
- **Frontend**: static HTML/CSS/JS, deployed on **Vercel** — `www.staydekho.com`
- **Backend**: Node/Express, deployed on **Railway** — `api.staydekho.com`
- **DB**: MongoDB Atlas (Mongoose models in `backend/db/models.js`)
- **Images**: Cloudinary, cloud name `dmmhsr4e7`, via shared `cldUrl()` helper
- **Admin panel**: `admin.html` — single-page app, tab-based (`showPage(name)` switches `.page-view` divs), calls backend through `js/api.js`'s `api.*` methods
- Git: commits pushed directly to `main` (no PR flow for this repo), Railway/Vercel auto-deploy on push

## Key backend files
- `backend/db/models.js` — all Mongoose schemas, exported at the bottom
- `backend/routes/bookings.js` — admin-authenticated booking CRUD + Proforma/Tax Invoice (`/api/bookings/:id/invoice`) + Owner Payout Statement (`/api/bookings/:id/owner-bill`)
- `backend/routes/invoice.js` — **public, no-auth** twins of the above, used in WhatsApp links: `/invoice/:id` (guest) and `/payout/:id` (owner). Mounted at `/` (not `/api`) in `server.js`.
- `backend/routes/operations.js` — bookings-log (the Add/Edit Booking admin form backs onto this), expenses, cleaning, payout summary
- `backend/services/whatsapp.js` — all outbound WhatsApp Cloud API sends (Meta Graph API v19.0), branches by `booking.platform`
- `backend/routes/whatsappWebhook.js` — Meta's delivery-status webhook for the MAIN WABA (self-managed)
- `backend/routes/interakt.js` — inbound webhook + admin inbox APIs for the SECOND WABA (Interakt-managed, +91 87692 22983)
- `backend/server.js` — route mounting, middleware order

## Business formulas (do not "simplify" without re-reading this)
- **Owner payout (OTA bookings)**: `ownerShare = Math.round((net_payout − remitted_tax) × 0.70)`
  - `net_payout` = RAW amount the OTA platform transfers (admin enters it pre-tax, on purpose)
  - `remitted_tax` = occupancy tax the OTA already remitted to govt on our behalf
  - The **public** owner-payout bill (`invoice.js /payout/:id`) must show only the final net-of-tax "Net Payout" figure and "Your Payout" — **never a tax line or the exact 70/30 split %** (forwarded link, no auth, shouldn't expose commission structure or tax mechanics)
  - The **admin-authenticated** owner-bill (`bookings.js /owner-bill`) CAN show the full breakdown including StayDekho's 30% share — that view is internal-only
- Direct/walk-in bookings: no platform deduction, split is on full guest-paid amount

## WhatsApp — two separate WABAs
1. **Main WABA** (self-managed, ID 3054997438040048) — payment method: MasterCard. Sends booking confirmations, invoices, payouts via `services/whatsapp.js`.
2. **Interakt-managed WABA** (+91 87692 22983, ID 1523541902725069) — Interakt is the BSP; needs `INTERAKT_API_KEY` env var + a webhook configured in Interakt's own dashboard pointing to `https://api.staydekho.com/api/interakt/webhook`. Used for the admin "WhatsApp Inbox" (`admin.html` → sidebar → 💬 WhatsApp Inbox) to view/reply to inbound leads without opening Interakt's dashboard.
3. OTA (Airbnb/Booking.com/etc.) booking confirmations need a separate Meta-approved template `staydekho_booking_confirmed_ota` (NOT YET CREATED as of 2026-10 — code in `whatsapp.js` will silently no-op until it exists) because Advance/Balance wording doesn't apply to OTA bookings (guest pays the platform, not us).

## WhatsApp platform (Interakt-style inbox, built in phases)
- Interakt plan ends **Mar 2027, not renewing** → everything must run on Meta Cloud API after. Cutover = migrate number + set `WA_PROVIDER=meta` / `WA_NOTIFY_PROVIDER=meta`, nothing rebuilt.
- `services/waProvider/` (interakt + meta adapters, one interface) · `services/waInbox.js` = the ONLY writer of WhatsAppLead/WhatsAppMessage (both webhooks + all sends) · `services/waLeadScore.js` (rule-based hot/warm/cold score, recomputed on read) · `services/waMedia.js` (inbound media → Cloudinary) · `services/waPush.js` (web push; VAPID keys auto-generated into SiteSetting `wa_vapid_keys` unless env set).
- Routes in `routes/interakt.js`, mounted at both `/api/wa` and `/api/interakt` (old webhook URL). Live updates = SSE `GET /api/wa/stream?token=`; frontend `js/wa-inbox.js` + `css/wa-inbox.css`; PWA = `admin.webmanifest` + `sw-admin.js` (scope `/admin`, push only, no caching).
- Never send real WhatsApp messages to guests while testing without Sanskar's explicit OK.
- **Two inboxes, one page** (since 2026-12-09): `WhatsAppLead.line` = `leads` (sales number, Interakt; sidebar "💬 Leads Inbox", team perm `whatsapp`) or `guests` (Meta notification number = `WHATSAPP_PHONE_NUMBER_ID`; sidebar "🔔 Guest Messages", team perm `wa_guests`). Unique key is (phone, line) — one chat per contact per business number, because the 24h window is per number. `waInbox.lineFor(provider, business_phone_id)` decides; a Meta number other than the notification one counts as `leads` (so the Mar 2027 cutover keeps working). `showPage('wa-guests')` reuses `page-wa-inbox`. One-off boot migrations live in `services/waMigrate.js` (flag rows `wa_migr_*`).
- Auto-reply (`services/waAutoReply.js`, scheduler every minute): config in SiteSetting `wa_autoreply`, edited from Inbox → 🤖 Auto-reply (admin only), default OFF. Only fresh conversations (no outbound chat in 24h), skips Won/Lost + guests with an active booking, once per lead per 24h, ignores backlog older than 30 min. Sent with `deliver({auto:true})` so the lead stays "needs reply".
- **Phone app shell** (≤768px / installed PWA): bottom tab bar `#m-tabbar` in `admin.html` (Home=Dashboard (admin only)/Leads/Guests/Bookings/More→sidebar), `mTab()`/`mTabSync()` set `body.pg-<page>`; admin always lands on Dashboard (Sanskar wants that, phone included), PWA `start_url` is `/admin.html`. Phone styles live at the bottom of `css/wa-inbox.css`. `wa-inbox.js` is `defer`, so `showPage` must not assume `loadWaLeads` exists yet. Bookings/Today render both the desktop table and phone cards (`mBookingCard`/`mTodayCard`, containers `.m-cards`); keep both in sync when changing a row. App icon = the real StayDekho wordmark (cut from the round logo) on a full-bleed red square, in `images/icons/`. No custom in-page splash — Android already shows icon+name on `background_color`; a second one faded over the dashboard and looked broken.
- **Contacts CRM** (Phase 2A, 2026-12-10): sidebar "📇 Contacts" → `page-contacts`, `js/crm.js` + `css/crm.css`, routes `routes/crm.js` at `/api/crm`, logic `services/crm.js`. One profile per phone = last 10 digits (`crm.keyOf`). Stays/spend/timeline are DERIVED on read from Booking + WhatsAppLead (both lines) + User (60s in-memory cache, `crm.invalidate()` after edits); only hand-typed fields (name/email/city/birthday/anniversary/tags/notes/`no_promo`) live in `CrmContact`. Spend = sum of past non-cancelled stays' `total_amount`. Team perm `contacts`; `spent` and booking money stripped for team. Inbox details pane shows a CRM badge via `GET /api/crm/lookup` (allowed for `contacts`/`whatsapp`/`wa_guests`). `no_promo` must be honoured by Phase 3 broadcasts. Phase 2B (2026-12-10): filters via query params on `GET /api/crm/contacts` (`quick`=repeat|upcoming|winback|occasions|leads, `tag`, `property`, `platform`, `month` YYYY-MM, `min_spent` admin-only, `promo_ok`), all whitelisted by `crm.normFilters` — reuse it for Phase 3 broadcast audiences. Saved groups = `CrmSegment` (`/api/crm/segments`, count recomputed on read). CSV export `/api/crm/export` is adminOnly (whole guest list leaves the system), with Excel formula-injection guard.
- **Templates manager** (Phase 3A, 2026-12-10): sidebar "📝 WA Templates" (admin only) → `page-wa-templates`, `js/wa-templates.js` + `css/wa-templates.css`, logic `services/waTemplates.js`, routes `/api/wa/tpl*` in `routes/interakt.js`. Leads line = `wa.active()`, Guests line = `wa.notifier()`; same provider → one group. Creating templates only works on Meta (Interakt's API can't). `{{n}}` → contact-field mapping stored in SiteSetting `wa_tpl_vars` keyed `provider:name:lang`; `waTemplates.fillVars()` never returns a blank param (Meta rejects those) — Phase 3B broadcasts must use it. Inbox template picker now loads templates for the chat's own line (`/api/wa/templates?line=`). Guest-ID photos button also on Today (table + phone cards) and in Contacts timeline (`guest_id_count`, counted per contact so legacy base64 blobs aren't loaded for everyone).
- **Broadcasts** (Phase 3B, 2026-12-10): sidebar "📣 Broadcasts" (admin only) → `page-wa-broadcasts`, `js/wa-broadcast.js`, logic `services/waBroadcast.js`, routes `routes/waBroadcast.js` at `/api/wa/broadcasts` (mounted before `/api/wa`). Models `WACampaign` + `WACampaignRecipient` (recipients snapshotted at confirm). Rails: start needs a test send to own number (`tested_at`, reset when template/mapping change) AND `confirm_count` equal to the live count (409 otherwise); Marketing templates skip `no_promo`; optional skip-if-broadcast-in-7-days; worker `tick()` every 3s, 8 sends/tick, claims recipients atomically, auto-pauses after 10 failures in a row, never retries a send interrupted by a restart. Messages are `kind:'broadcast'` + `campaign_id`, attached to an existing chat without bumping it (a chat is created only when the guest replies). `waBroadcast.onInbound` (called from `recordInbound`): reply within 72h → `replied_at`; "STOP" → CrmContact `no_promo`. Settings (test phone, ₹ rates) in SiteSetting `wa_bc_settings`.
- **Automations** (Phase 4A, 2026-12-10): sidebar "⚙️ Automations" (admin only) → `page-wa-automations`, `js/wa-automations.js`, logic `services/waAutomations.js`, routes `routes/waAutomations.js` at `/api/wa/automations`. Config in SiteSetting `wa_automations`. (1) On/off switches for the built-in scheduler reminders (`builtinOn(id)` checked in `scheduler.js`; event sends like booking confirmation stay always-on). (2) Template journeys, all default OFF: lead follow-up #1/#2 (Leads-number template only, stops when the guest replies/books/Won/Lost; a "cycle" = lead's `last_inbound_at`), before arrival, come-back offer, trip anniversary, birthday/anniversary. Cron every 15 min; quiet hours + per-guest daily cap (a capped send releases its claim so it retries later); Marketing skips `no_promo`; `WAAutoLog` unique (automation, ref) is claimed BEFORE sending, a stale `sending` row is failed, never retried. (3) Keyword replies (free text, from `recordInbound`, whole-word match, once per lead per rule per day, optional skip if a human replied in 30 min). Sends use `deliver({auto:true})` with sender `auto:<id>` so "needs reply" stays honest.
- **SiteSetting keys starting `wa_` are private** — the public `GET /api/site-settings` filters them out. Never store a secret in SiteSetting without the `wa_` (or another filtered) prefix. VAPID keys live in `wa_vapid_keys_v2` (v1 leaked publicly and was rotated 2026-12-09).

## SEO
- Per-page meta/titles, JSON-LD (LodgingBusiness/FAQPage/TouristDestination), `sitemap-static.xml`, canonical tags already done for main pages
- Pattern for new SEO landing pages: static HTML page (not the dynamic `/travel-guide.html` system), e.g. `udaipur-private-pool-villas.html`, `udaipur-travel-guide.html` — add to `sitemap-static.xml` + internal links from `index.html` footer

## Team access (restricted admin dashboard, no financial data)
- `User.role` can be `user` | `admin` | `team`. `team` also has `User.permissions: string[]` from `['bookings','properties','operations','reviews','reels']`.
- `middleware/auth.js` → `teamOrAdmin(perm)` gates a route for admin OR a team user with that permission. `stripBookingMoney(data, role)` deletes `amount/total_amount/balance_amount/net_payout/remitted_tax/advance_amount` from booking objects for non-admins — used in `GET /api/admin/bookings`.
- Financial routes (stats, users, accounts, expenses, payout-summary, dashboard, monthly-report, bookings-log, WhatsApp diagnostics `/api/wa/health`) stay `adminOnly` — team never gets these regardless of permissions.
- Frontend: `admin.html` → `applyTeamRestrictions()` hides sidebar links per `SIDEBAR_PERM_PAGES` map; `fmtMoney()` returns `—` for team accounts (defense in depth — real numbers are already stripped server-side, this just avoids a misleading `₹0`).
- Admin manages this from **Staff page → "Dashboard Access" sub-tab** (not the Users page — Users is guests only). Two ways to grant access: (1) "+ Add Team Member" → `POST /api/admin/team` — admin sets name/email/password/permissions directly, no self-signup needed, shown once in an alert to copy/share; (2) "✏️ Edit Access" on an existing team/admin row → `PUT /api/admin/users/:id/role`.
- WhatsApp Inbox uses `teamOrAdmin('whatsapp')`: team sees only chats assigned to them + unassigned (can "Take chat", can't assign to others); `quote_amount` is stripped for team.
- Known gap: "Operations / PMS" sidebar page bundles cleaning tasks with expenses/payout UI in one hub — not split yet, so team gets zero access to it even though the `operations` permission exists on the backend (`/api/operations/cleaning`, `/api/staff/tasks/*`) for future use.

## Known pending items
- **WhatsApp Inbox not live yet** — code is pushed (`backend/routes/interakt.js`, `WhatsAppLead`/`WhatsAppMessage` models in `db/models.js`, admin.html "💬 WhatsApp Inbox" tab, `api.wa*` methods in `js/api.js`), but needs 2 manual steps from the user before it works: (1) set `INTERAKT_API_KEY` in Railway env vars (from Interakt dashboard → Settings → API Key), (2) set webhook URL `https://api.staydekho.com/api/interakt/webhook` in Interakt dashboard → Settings → Webhook. Until both are done, leads won't flow in and replies will fail.
- `staydekho_booking_confirmed_ota` WhatsApp template — needs creation/approval in Meta Business Manager (user's task, not code)
- PDF-as-WhatsApp-attachment for invoices — explained, not built; needs Puppeteer PDF gen + new Meta "Document Header" template
- Udaipur travel guide rental section — deferred, add later
- 11 properties with thin/missing descriptions — user needs to write these
- Travel guide SEO strategy (itinerary sub-pages, group-trip angle, backlinks) — discussed as a plan, not yet built

## Working conventions
- User (Sanskar) writes in Hinglish — respond in Hinglish for chat, English for code/comments
- No comments explaining WHAT code does; only WHY when non-obvious
- Verify financial/calculation changes against the system's own documented formula (e.g., admin.html's Add Booking modal help-text) before generalizing from one example
- This repo is not a git repository with PR flow — direct commits to `main`, confirm before pushing
