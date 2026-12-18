// The 4 Seasons RV Park website + online reservations.
// Runs behind Apache (which handles HTTPS via Cloudflare) on 127.0.0.1:PORT.
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const config = require("./lib/config");
const { pool, migrate, withBookingLock } = require("./lib/db");
const sites = require("./lib/sites");
const { calendar, bookedCounts } = require("./lib/availability");
const { addDays, isValidDate, todayIn, nightsBetween } = require("./lib/dates");
const { RATES, REGULAR } = require("./lib/pricing");
const stripe = require("./lib/stripe");
const mailer = require("./lib/mailer");
const sms = require("./lib/sms");
const auth = require("./lib/auth");
const users = require("./lib/users");
const notify = require("./lib/notify");
const stats = require("./lib/stats");
const { BookingError } = require("./lib/errors");
const R = require("./lib/reservations");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  strictTransportSecurity: false, // Cloudflare handles HTTPS
}));
app.use((req, res, next) => {
  if (config.noindex) res.set("X-Robots-Tag", "noindex, nofollow");
  next();
});

// Stripe webhook needs the raw body to check the signature, so it comes
// before express.json().
app.post("/api/stripe/webhook", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  if (!stripe.isConfigured()) return res.status(503).end();
  let event;
  try {
    event = stripe.verifyWebhook(req.body, req.headers["stripe-signature"]);
  } catch (error) {
    console.warn("Bad Stripe webhook signature:", error.message);
    return res.status(400).send("Bad signature");
  }
  try {
    const [seen] = await pool.query("INSERT IGNORE INTO stripe_events (id, type) VALUES (?, ?)", [event.id, event.type]);
    if (seen.affectedRows === 0) return res.json({ received: true, duplicate: true });
    const obj = event.data.object;
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await R.confirmFromSession(obj);
    } else if (event.type === "checkout.session.expired") {
      await R.expireFromSession(obj);
    }
    res.json({ received: true });
  } catch (error) {
    console.error("Webhook handling failed:", error);
    await pool.query("DELETE FROM stripe_events WHERE id = ?", [event.id]).catch(() => {});
    res.status(500).end(); // Stripe will retry
  }
});

app.use(express.json({ limit: "20kb" }));

const apiLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });
const bookLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false });
app.use("/api/", apiLimiter);
app.use("/api/", auth.loadSession);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ------------------------------------------------------------ public API
app.get("/api/info", (req, res) => {
  const p = config.park;
  res.json({
    today: todayIn(p.timeZone),
    maxDate: addDays(todayIn(p.timeZone), p.bookingWindowDays),
    maxNights: p.maxNights,
    maxRigLengthFt: p.maxRigLengthFt,
    minRigLengthFt: p.minRigLengthFt,
    freeCancelHours: p.freeCancelHours,
    rates: { regular: REGULAR, passport_america: RATES.passport_america.nightly, coast_to_coast: RATES.coast_to_coast.nightly },
    onlineBooking: true,
    bookingMode: R.bookingMode(),
  });
});

app.get("/api/availability", wrap(async (req, res) => {
  const today = todayIn(config.park.timeZone);
  const from = isValidDate(req.query.from) && req.query.from >= today ? req.query.from : today;
  let to = isValidDate(req.query.to) ? req.query.to : addDays(from, 62);
  if (nightsBetween(from, to) > 120) to = addDays(from, 120);
  if (to <= from) return res.json({ nights: [] });
  res.json({ nights: await calendar(pool, from, to) });
}));

app.post("/api/quote", wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await R.getQuote({
    arrival: b.arrival, departure: b.departure, rigLengthFt: b.rigLengthFt, needsSewer: b.needsSewer, rateType: b.rateType,
  }));
}));

app.post("/api/reservations", bookLimiter, wrap(async (req, res) => {
  const body = { ...(req.body || {}) };
  let userId = null;
  // A logged-in guest books under their own account and email.
  if (req.session?.role === "guest") {
    userId = req.session.userId;
    body.email = req.session.user.email;
  }
  const { reservationUrl, checkoutUrl } = await R.createReservation(body, { userId });
  res.status(201).json(reservationUrl ? { reservationUrl } : { checkoutUrl });
}));

app.get("/api/reservations/:token", wrap(async (req, res) => {
  let r = await R.findByToken(req.params.token);
  if (!r) return res.status(404).json({ error: "Reservation not found." });
  r = await R.refreshPending(r);
  res.json(R.publicView(r));
}));

app.post("/api/reservations/:token/cancel", bookLimiter, wrap(async (req, res) => {
  const r = await R.findByToken(req.params.token);
  if (!r) return res.status(404).json({ error: "Reservation not found." });
  const updated = await R.cancel(r, { by: "guest", refund: "policy" });
  res.json(R.publicView(updated));
}));

// -------------------------------------------------------- logins (all)
app.get("/api/me", (req, res) => {
  const s = req.session;
  if (!s) return res.json({ loggedIn: false });
  res.json({
    loggedIn: true,
    role: s.role,
    name: s.name,
    builtIn: !s.userId,
    mustChangePassword: !!s.user?.must_change_password,
    ...(s.role === "guest" ? { profile: users.view(s.user) } : { email: s.user?.email || null }),
  });
});

app.post("/api/logout", wrap(async (req, res) => {
  await auth.destroySession(req, res);
  res.json({ ok: true });
}));

// Owner / staff password login.
app.post("/api/staff/login", loginLimiter, wrap(async (req, res) => {
  const result = await auth.staffLogin(req.body?.login, req.body?.password);
  if (!result) return res.status(400).json({ error: "Wrong email or password." });
  await auth.createSession(res, result);
  res.json({ ok: true, role: result.role, mustChangePassword: !!result.mustChange });
}));

app.post("/api/me/password", loginLimiter, auth.requireStaff, wrap(async (req, res) => {
  const s = req.session;
  if (!s.userId) return res.status(400).json({ error: "The built-in owner password is set in the server's settings file." });
  if (!s.user.must_change_password) {
    const ok = await auth.staffLogin(s.user.email, req.body?.currentPassword);
    if (!ok) return res.status(400).json({ error: "Your current password isn't right." });
  }
  const problem = auth.checkNewPassword(req.body?.newPassword);
  if (problem) return res.status(400).json({ error: problem });
  await auth.setPassword(s.userId, req.body.newPassword);
  await auth.endUserSessions(s.userId);
  await auth.createSession(res, { userId: s.userId, role: s.role });
  res.json({ ok: true });
}));

// Guests: ask for a one-time login link by email. Always answers the same
// way so it can't be used to find out who has an account.
app.post("/api/account/login-link", loginLimiter, wrap(async (req, res) => {
  const user = await users.findByEmail(req.body?.email);
  if (user && user.active) {
    const [[recent]] = await pool.query(
      "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND kind IN ('login_link','staff_hint') AND created_at > UTC_TIMESTAMP() - INTERVAL 1 MINUTE",
      [user.id],
    );
    if (Number(recent.n) > 0) {
      // Asked within the last minute: don't send another.
    } else if (user.role === "guest") {
      const url = await auth.createLoginLink(user.id, "login");
      await notify.email("login_link", user.email, () => mailer.sendLoginLink(user, url, "login"), { userId: user.id });
    } else {
      // Staff and owners log in with a password at /admin; tell them so.
      await notify.email("staff_hint", user.email, () => mailer.sendStaffHint(user, `${config.publicUrl}/admin`), { userId: user.id });
    }
  }
  res.json({ ok: true, emailOn: mailer.isConfigured() });
}));

app.get("/account/login/:secret", wrap(async (req, res) => {
  const user = await auth.redeemLoginLink(req.params.secret);
  if (!user) return res.redirect(303, "/account?link=expired");
  await auth.createSession(res, { userId: user.id, role: "guest" });
  res.redirect(303, "/account");
}));

// ------------------------------------------------------- guest account
app.get("/api/account", auth.requireGuest, wrap(async (req, res) => {
  const [rows] = await pool.query(
    "SELECT * FROM reservations WHERE user_id = ? AND status IN ('confirmed','cancelled') ORDER BY arrival DESC LIMIT 200",
    [req.session.userId],
  );
  const today = todayIn(config.park.timeZone);
  const stays = rows.map((r) => ({ ...R.publicView(r), manageUrl: `/reservation/${r.manage_token}` }));
  res.json({
    profile: users.view(req.session.user),
    upcoming: stays.filter((s) => s.status === "confirmed" && s.departure > today).reverse(),
    past: stays.filter((s) => !(s.status === "confirmed" && s.departure > today)),
  });
}));

app.patch("/api/account", auth.requireGuest, wrap(async (req, res) => {
  const b = req.body || {};
  const allowed = { firstName: b.firstName, lastName: b.lastName, phone: b.phone, rigLengthFt: b.rigLengthFt, needsSewer: b.needsSewer, smsOptIn: b.smsOptIn };
  for (const k of Object.keys(allowed)) if (allowed[k] === undefined) delete allowed[k];
  const u = await users.update(req.session.userId, allowed);
  // Their upcoming stays follow their texting choice.
  if (b.smsOptIn !== undefined) {
    await pool.query("UPDATE reservations SET sms_opt_in = ? WHERE user_id = ? AND status = 'confirmed' AND departure > ?",
      [b.smsOptIn ? 1 : 0, u.id, todayIn(config.park.timeZone)]);
  }
  res.json({ profile: users.view(u) });
}));

// ------------------------------------------------------------- admin API
app.use("/api/admin", auth.requireStaff);

app.get("/api/admin/status", (req, res) => {
  res.json({
    stripe: stripe.isConfigured(),
    bookingMode: R.bookingMode(),
    email: mailer.isConfigured(),
    sms: sms.isConfigured(),
    testMode: config.stripe.secretKey.startsWith("sk_test_"),
    me: { role: req.session.role, name: req.session.name, userId: req.session.userId },
    today: todayIn(config.park.timeZone),
    totalSites: config.park.totalSites,
  });
});

function adminView(r) {
  return {
    ...R.publicView(r),
    id: r.id,
    userId: r.user_id,
    siteNumber: r.site_number,
    checkedInAt: r.checked_in_at,
    checkedInBy: r.checked_in_by,
    adminNotes: r.admin_notes,
    guestNotes: r.guest_notes,
    cancelledBy: r.cancelled_by,
    createdAt: r.created_at,
    confirmedAt: r.confirmed_at,
    stripePaymentIntent: r.stripe_payment_intent,
  };
}

app.get("/api/admin/reservations", wrap(async (req, res) => {
  const where = [];
  const args = [];
  const status = req.query.status || "active";
  const today = todayIn(config.park.timeZone);
  if (status === "active") {
    where.push("status = 'confirmed' AND departure >= ?");
    args.push(today);
  } else if (status === "past") {
    where.push("status = 'confirmed' AND departure < ?");
    args.push(today);
  } else if (["confirmed", "cancelled", "pending", "expired"].includes(status)) {
    where.push("status = ?");
    args.push(status);
  }
  if (isValidDate(req.query.date)) {
    where.push("arrival <= ? AND departure > ?");
    args.push(req.query.date, req.query.date);
  }
  if (Number(req.query.userId)) {
    where.push("user_id = ?");
    args.push(Number(req.query.userId));
  }
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  if (q) {
    where.push("(code LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR phone LIKE ? OR site_number = ?)");
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    args.push(like, like, like, like, like, q);
  }
  const order = status === "active" || status === "confirmed" ? "arrival ASC, id ASC" : "created_at DESC";
  const [rows] = await pool.query(
    `SELECT * FROM reservations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT 500`,
    args,
  );
  res.json({ reservations: rows.map(adminView) });
}));

// Today at a glance: who's arriving, who's leaving, who's here.
app.get("/api/admin/today", wrap(async (req, res) => {
  const day = isValidDate(req.query.date) ? req.query.date : todayIn(config.park.timeZone);
  const [arrivals] = await pool.query("SELECT * FROM reservations WHERE status = 'confirmed' AND arrival = ? ORDER BY last_name, first_name", [day]);
  const [departures] = await pool.query("SELECT * FROM reservations WHERE status = 'confirmed' AND departure = ? ORDER BY site_number + 0, last_name", [day]);
  const [staying] = await pool.query(
    "SELECT * FROM reservations WHERE status = 'confirmed' AND arrival < ? AND departure > ? ORDER BY site_number + 0, last_name",
    [day, day],
  );
  res.json({
    date: day,
    arrivals: arrivals.map(adminView),
    departures: departures.map(adminView),
    staying: staying.map(adminView),
    sitesInUse: arrivals.length + staying.length,
    totalSites: config.park.totalSites,
  });
}));

app.get("/api/admin/occupancy", wrap(async (req, res) => {
  const from = isValidDate(req.query.from) ? req.query.from : todayIn(config.park.timeZone);
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 120);
  const counts = await bookedCounts(pool, from, addDays(from, days));
  res.json({
    totalSites: config.park.totalSites,
    sewerSites: config.park.sewerSites,
    nights: Object.entries(counts).map(([date, c]) => ({ date, ...c })),
  });
}));

// Phone / walk-in booking made by staff (always pay at check-in).
app.post("/api/admin/reservations", wrap(async (req, res) => {
  const b = req.body || {};
  let userId = Number(b.userId) || null;
  if (userId) {
    const u = await users.findById(userId);
    if (!u || u.role !== "guest") return res.status(400).json({ error: "Unknown guest account." });
    Object.assign(b, { firstName: b.firstName || u.first_name, lastName: b.lastName || u.last_name, email: u.email, phone: b.phone || u.phone });
  }
  const created = await R.createReservation(b, { by: "staff", userId });
  res.status(201).json(adminView(await R.findById(created.id)));
}));

app.patch("/api/admin/reservations/:id", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  const b = req.body || {};
  const notes = typeof b.adminNotes === "string" ? b.adminNotes.slice(0, 5000) : r.admin_notes;
  if (b.siteNumber !== undefined) {
    const site = sites.normalize(b.siteNumber);
    // Locked so two people can't put different guests on the same site at once.
    await withBookingLock(async (conn) => {
      const [[fresh]] = await conn.query("SELECT * FROM reservations WHERE id = ?", [r.id]);
      if (site !== null && fresh.status !== "confirmed") throw new BookingError("Only active reservations can get a site.", 409);
      if (site !== fresh.site_number) await sites.checkAssignment(conn, fresh, site);
      await conn.query("UPDATE reservations SET site_number = ?, admin_notes = ? WHERE id = ?", [site, notes || null, r.id]);
    });
  } else {
    await pool.query("UPDATE reservations SET admin_notes = ? WHERE id = ?", [notes || null, r.id]);
  }
  const updated = await R.findById(r.id);
  if (updated.site_number && updated.site_number !== r.site_number) {
    notify.siteAssigned(updated).catch((e) => console.error("Site text failed:", e.message));
  }
  res.json(adminView(updated));
}));

// Which sites this guest can go on (free those nights, sewer if needed).
app.get("/api/admin/reservations/:id/sites", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  res.json({ current: r.site_number, needsSewer: !!r.needs_sewer, sites: await sites.optionsFor(pool, r) });
}));

// Calendar for every site: confirmed stays in [from, from + days).
app.get("/api/admin/sites", wrap(async (req, res) => {
  const from = isValidDate(req.query.from) ? req.query.from : todayIn(config.park.timeZone);
  const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 62);
  const to = addDays(from, days);
  const [rows] = await pool.query(
    "SELECT * FROM reservations WHERE status = 'confirmed' AND arrival < ? AND departure > ? ORDER BY arrival, id",
    [to, from],
  );
  res.json({ from, days, today: todayIn(config.park.timeZone), sites: sites.SITES, stays: rows.map(adminView) });
}));

app.post("/api/admin/reservations/:id/checkin", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  if (r.status !== "confirmed") return res.status(409).json({ error: "Only active reservations can be checked in." });
  if (req.body?.checkedIn === true) {
    await pool.query("UPDATE reservations SET checked_in_at = UTC_TIMESTAMP(), checked_in_by = ? WHERE id = ? AND checked_in_at IS NULL",
      [req.session.name.slice(0, 120), r.id]);
  } else {
    await pool.query("UPDATE reservations SET checked_in_at = NULL, checked_in_by = NULL WHERE id = ?", [r.id]);
  }
  res.json(adminView(await R.findById(r.id)));
}));

app.post("/api/admin/reservations/:id/cancel", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  const refund = ["full", "none", "policy"].includes(req.body?.refund) ? req.body.refund : "policy";
  res.json(adminView(await R.cancel(r, { by: "admin", refund })));
}));

app.get("/api/admin/reservations/:id/messages", wrap(async (req, res) => {
  const [rows] = await pool.query(
    "SELECT channel, kind, recipient, status, detail, created_at FROM messages WHERE reservation_id = ? ORDER BY id DESC LIMIT 50",
    [Number(req.params.id)],
  );
  res.json({ messages: rows });
}));

app.get("/api/admin/stats", wrap(async (req, res) => {
  const m = (v) => (typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined);
  res.json(await stats.summary(pool, { fromMonth: m(req.query.from), toMonth: m(req.query.to) }));
}));

// ----------------------------------------------------------------- users
// Staff can manage guest accounts; only owners can manage staff/owners.
const canManage = (session, role) => session.role === "owner" || role === "guest";

app.get("/api/admin/users", wrap(async (req, res) => {
  const role = req.query.role === "staff" ? "staff" : "guest";
  if (role === "staff" && req.session.role !== "owner") return res.status(403).json({ error: "Only an owner can see staff accounts." });
  res.json({ users: await users.list({ role, q: req.query.q }) });
}));

async function inviteGuest(user) {
  const url = await auth.createLoginLink(user.id, "invite");
  await notify.email("invite", user.email, () => mailer.sendLoginLink(user, url, "invite"), { userId: user.id });
  return url;
}

app.post("/api/admin/users", wrap(async (req, res) => {
  const b = req.body || {};
  if (!canManage(req.session, b.role)) return res.status(403).json({ error: "Only an owner can add staff." });
  const user = await users.create(b, req.session.userId);
  const out = { user: users.view(user) };
  if (user.role === "guest") {
    if (b.sendInvite !== false) {
      out.inviteUrl = await inviteGuest(user);
      out.emailSent = mailer.isConfigured();
    }
  } else {
    out.temporaryPassword = auth.temporaryPassword();
    await auth.setPassword(user.id, out.temporaryPassword, { mustChange: true });
  }
  res.status(201).json(out);
}));

app.patch("/api/admin/users/:id", wrap(async (req, res) => {
  const target = await users.findById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: "Not found." });
  const b = req.body || {};
  if (!canManage(req.session, target.role) || (b.role && !canManage(req.session, b.role))) {
    return res.status(403).json({ error: "Only an owner can change staff accounts." });
  }
  if (target.id === req.session.userId && (b.active === false || (b.role && b.role !== target.role))) {
    return res.status(400).json({ error: "You can't deactivate yourself or change your own role." });
  }
  if ((b.role && auth.isStaffRole(target.role) !== auth.isStaffRole(b.role))) {
    return res.status(400).json({ error: "Guests and staff are separate accounts. Make a new account instead." });
  }
  const updated = await users.update(target.id, b);
  if (!updated.active || updated.role !== target.role) await auth.endUserSessions(target.id);
  res.json({ user: users.view(updated) });
}));

// Delete an account. Staff can delete guests; only owners can delete staff.
app.delete("/api/admin/users/:id", wrap(async (req, res) => {
  const target = await users.findById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: "Not found." });
  if (!canManage(req.session, target.role)) return res.status(403).json({ error: "Only an owner can delete staff." });
  if (target.id === req.session.userId) return res.status(400).json({ error: "You can't delete your own login." });
  if (target.role === "owner" && target.active && (await users.activeOwnerCount()) <= 1 && !auth.builtInOwnerConfigured()) {
    return res.status(400).json({ error: "This is the last owner login. Add another owner first." });
  }
  await users.remove(target.id);
  res.json({ ok: true });
}));

app.post("/api/admin/users/:id/invite", wrap(async (req, res) => {
  const user = await users.findById(Number(req.params.id));
  if (!user || user.role !== "guest") return res.status(404).json({ error: "Not found." });
  if (!user.active) return res.status(400).json({ error: "This account is turned off." });
  res.json({ inviteUrl: await inviteGuest(user), emailSent: mailer.isConfigured() });
}));

app.post("/api/admin/users/:id/reset-password", auth.requireOwner, wrap(async (req, res) => {
  const user = await users.findById(Number(req.params.id));
  if (!user || !auth.isStaffRole(user.role)) return res.status(404).json({ error: "Not found." });
  const temporaryPassword = auth.temporaryPassword();
  await auth.setPassword(user.id, temporaryPassword, { mustChange: true });
  await auth.endUserSessions(user.id);
  res.json({ temporaryPassword });
}));

// ------------------------------------------------------------------ pages
const pub = path.join(__dirname, "public");
const fs = require("fs");
// Pages link their scripts and styles with ?v=<start time>, so after every
// deploy browsers load the new files instead of an old cached copy.
const BUILD = Date.now().toString(36);
const pageCache = new Map();
function sendPage(res, file) {
  if (!pageCache.has(file)) {
    const html = fs.readFileSync(path.join(pub, file), "utf8")
      .replace(/(\/assets\/(?:js|css)\/[\w.-]+\.(?:js|css))"/g, `$1?v=${BUILD}"`);
    pageCache.set(file, html);
  }
  res.set("Cache-Control", "no-cache").type("html").send(pageCache.get(file));
}
app.get(["/", "/index.html"], (req, res) => sendPage(res, "index.html"));
app.get("/reservation/:token", (req, res) => sendPage(res, "reservation.html"));
app.get(["/admin", "/admin.html"], (req, res) => sendPage(res, "admin.html"));
app.get(["/account", "/account.html"], (req, res) => sendPage(res, "account.html"));
// Pages, scripts and styles are re-checked on every visit (cheap 304s), so a
// deploy shows up right away. Photos rarely change and are cached for a day.
app.use(express.static(pub, {
  extensions: ["html"],
  setHeaders(res, filePath) {
    res.set("Cache-Control", /\.(jpe?g|png|webp|svg|ico)$/i.test(filePath) ? "public, max-age=86400" : "no-cache");
  },
}));

app.use("/api/", (req, res) => res.status(404).json({ error: "Not found." }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, "404.html")));

// ------------------------------------------------------------------ errors
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof BookingError) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Bad request." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again or call us." });
});

migrate()
  .then(() => {
    app.listen(config.port, "127.0.0.1", () => {
      console.log(`4 Seasons RV Park app on 127.0.0.1:${config.port} (booking: ${R.bookingMode() === "pay" ? "pay online" : "pay at check-in"}, email ${mailer.isConfigured() ? "on" : "off"}, texts ${sms.isConfigured() ? "on" : "off"})`);
      notify.startReminderTimer();
    });
  })
  .catch((error) => {
    console.error("Database setup failed:", error.message);
    process.exit(1);
  });
