// The 4 Seasons RV Park website + online reservations.
// Runs behind Apache (which handles HTTPS via Cloudflare) on 127.0.0.1:PORT.
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const config = require("./lib/config");
const { pool, migrate } = require("./lib/db");
const { calendar, bookedCounts } = require("./lib/availability");
const { addDays, isValidDate, todayIn, nightsBetween } = require("./lib/dates");
const { RATES, REGULAR } = require("./lib/pricing");
const stripe = require("./lib/stripe");
const mailer = require("./lib/mailer");
const auth = require("./lib/admin-auth");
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
  res.status(201).json(await R.createReservation(req.body || {}));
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

// ------------------------------------------------------------- admin API
app.post("/api/admin/login", loginLimiter, wrap(async (req, res) => {
  if (!auth.isConfigured()) return res.status(503).json({ error: "Admin login is not set up on the server yet." });
  const ok = await auth.checkLogin(req.body?.username, req.body?.password);
  if (!ok) return res.status(401).json({ error: "Wrong username or password." });
  auth.issueCookie(res);
  res.json({ ok: true });
}));

app.post("/api/admin/logout", (req, res) => {
  auth.clearCookie(res);
  res.json({ ok: true });
});

app.use("/api/admin", auth.requireAdmin);

app.get("/api/admin/status", (req, res) => {
  res.json({ stripe: stripe.isConfigured(), bookingMode: R.bookingMode(), email: mailer.isConfigured(), testMode: config.stripe.secretKey.startsWith("sk_test_") });
});

function adminView(r) {
  return {
    ...R.publicView(r),
    id: r.id,
    siteNumber: r.site_number,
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
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  if (q) {
    where.push("(code LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR phone LIKE ?)");
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    args.push(like, like, like, like, like);
  }
  const order = status === "active" || status === "confirmed" ? "arrival ASC, id ASC" : "created_at DESC";
  const [rows] = await pool.query(
    `SELECT * FROM reservations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT 500`,
    args,
  );
  res.json({ reservations: rows.map(adminView) });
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

app.patch("/api/admin/reservations/:id", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  const site = typeof req.body?.siteNumber === "string" ? req.body.siteNumber.trim().slice(0, 10) : r.site_number;
  const notes = typeof req.body?.adminNotes === "string" ? req.body.adminNotes.slice(0, 5000) : r.admin_notes;
  await pool.query("UPDATE reservations SET site_number = ?, admin_notes = ? WHERE id = ?", [site || null, notes || null, r.id]);
  res.json(adminView(await R.findById(r.id)));
}));

app.post("/api/admin/reservations/:id/cancel", wrap(async (req, res) => {
  const r = await R.findById(Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Not found." });
  const refund = ["full", "none", "policy"].includes(req.body?.refund) ? req.body.refund : "policy";
  res.json(adminView(await R.cancel(r, { by: "admin", refund })));
}));

// ------------------------------------------------------------------ pages
const pub = path.join(__dirname, "public");
app.get("/reservation/:token", (req, res) => res.sendFile(path.join(pub, "reservation.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(pub, "admin.html")));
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
  if (err instanceof R.BookingError) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Bad request." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again or call us." });
});

migrate()
  .then(() => {
    app.listen(config.port, "127.0.0.1", () => {
      console.log(`4 Seasons RV Park app on 127.0.0.1:${config.port} (booking: ${R.bookingMode() === "pay" ? "pay online" : "pay at check-in"}, email ${mailer.isConfigured() ? "on" : "off"})`);
    });
  })
  .catch((error) => {
    console.error("Database setup failed:", error.message);
    process.exit(1);
  });
