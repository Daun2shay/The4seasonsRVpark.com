// All settings come from environment variables. On the server they are in
// /etc/<service>.env (root-only, never in git). See README.md.
require("dotenv").config({ quiet: true });

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required setting ${name}`);
  return value;
}

const config = {
  port: Number(process.env.PORT || 3001),
  publicUrl: (process.env.PUBLIC_URL || "http://localhost:3001").replace(/\/$/, ""),
  // Demo/staging: tell search engines not to index anything.
  noindex: process.env.NOINDEX === "1",

  db: {
    // DB_SOCKET (the local MySQL socket) is preferred on the server: it is
    // secure without TLS. Otherwise connect over TCP to DB_HOST:DB_PORT.
    ...(process.env.DB_SOCKET
      ? { socketPath: process.env.DB_SOCKET }
      : { host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 3306) }),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
    database: required("DB_NAME"),
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || "",
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
  },

  mail: {
    resendApiKey: process.env.RESEND_API_KEY || "",
    from: process.env.MAIL_FROM || "The 4 Seasons RV Park <reservations@the4seasonsrvpark.com>",
    replyTo: process.env.MAIL_REPLY_TO || "",
    ownerEmail: process.env.OWNER_EMAIL || "",
  },

  // Text messages (optional). Use either a phone number (TWILIO_FROM, e.g.
  // +13085550100) or a Messaging Service SID (MG...) registered for A2P 10DLC.
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID || "",
    authToken: process.env.TWILIO_AUTH_TOKEN || "",
    from: process.env.TWILIO_FROM || "",
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID || "",
  },

  admin: {
    username: process.env.ADMIN_USERNAME || "admin",
    passwordHash: process.env.ADMIN_PASSWORD_HASH || "",
  },

  park: {
    name: "The 4 Seasons RV Park",
    phone: "(308) 962-4168",
    timeZone: "America/Chicago",
    checkInTime: "15:00",
    checkOutTime: "11:00",
    totalSites: 38,
    sewerSites: 35,
    maxRigLengthFt: 100,
    minRigLengthFt: 10,
    maxNights: 180,
    bookingWindowDays: 365,
    // Free cancellation until this many hours before check-in time.
    freeCancelHours: 24,
    // Minutes a site is held while the guest is on the Stripe payment page.
    // Stripe Checkout sessions last at least 30 minutes.
    holdMinutes: 31,
  },
};

module.exports = config;
