// Logins and sessions for owners, staff and guests.
//  - Owner/staff: email + password (owners create staff with a temporary
//    password they must change on first login). The built-in owner login from
//    ADMIN_USERNAME / ADMIN_PASSWORD_HASH always works, so you can't lock
//    yourself out.
//  - Guests: a one-time link emailed to them (no password).
// Session cookies and link secrets are random; only their SHA-256 hashes are
// stored, so a database leak doesn't hand out logins.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const config = require("./config");
const { pool } = require("./db");

const COOKIE = "fs_session";
const STAFF_HOURS = 12;
const GUEST_DAYS = 30;
const LINK_MINUTES = 30;
const INVITE_DAYS = 7;

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const randomSecret = () => crypto.randomBytes(32).toString("base64url");

function isStaffRole(role) {
  return role === "owner" || role === "staff";
}

// ------------------------------------------------------------ sessions
async function createSession(res, { userId, role }) {
  const secret = randomSecret();
  const hours = isStaffRole(role) ? STAFF_HOURS : GUEST_DAYS * 24;
  await pool.query(
    "INSERT INTO sessions (id_hash, user_id, role, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? HOUR)",
    [sha256(secret), userId, role, hours],
  );
  if (userId) await pool.query("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?", [userId]);
  res.cookie(COOKIE, secret, {
    httpOnly: true,
    secure: true,
    // Lax so the emailed login link (a click from another site) keeps the cookie.
    sameSite: "lax",
    path: "/",
    maxAge: hours * 3600000,
  });
}

function readCookie(req) {
  const header = req.headers.cookie || "";
  const match = header.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  const value = match ? match.slice(COOKIE.length + 1) : "";
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

// Loads req.session = { role, userId, user } (or null) for every request.
async function loadSession(req, res, next) {
  req.session = null;
  const secret = readCookie(req);
  if (!secret) return next();
  try {
    const [[s]] = await pool.query(
      "SELECT * FROM sessions WHERE id_hash = ? AND expires_at > UTC_TIMESTAMP()",
      [sha256(secret)],
    );
    if (!s) return next();
    if (s.user_id) {
      const [[u]] = await pool.query("SELECT * FROM users WHERE id = ?", [s.user_id]);
      if (!u || !u.active || u.role !== s.role) return next();
      req.session = { role: u.role, userId: u.id, user: u, name: `${u.first_name} ${u.last_name}` };
    } else {
      req.session = { role: "owner", userId: null, user: null, name: "Owner (built-in login)" };
    }
    next();
  } catch (error) {
    next(error);
  }
}

async function destroySession(req, res) {
  const secret = readCookie(req);
  if (secret) await pool.query("DELETE FROM sessions WHERE id_hash = ?", [sha256(secret)]);
  res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
}

async function endUserSessions(userId) {
  await pool.query("DELETE FROM sessions WHERE user_id = ?", [userId]);
}

// "Not logged in" is a 403 with needLogin, never a 401: the demo site sits
// behind Apache's password prompt, and a 401 from the app makes browsers
// forget that password (and ask for it again).
const needLogin = (res) => res.status(403).json({ error: "Please log in.", needLogin: true });
const requireStaff = (req, res, next) =>
  (req.session && isStaffRole(req.session.role) ? next() : needLogin(res));
const requireOwner = (req, res, next) =>
  (req.session?.role === "owner" ? next() : res.status(403).json({ error: "Only an owner can do that." }));
const requireGuest = (req, res, next) =>
  (req.session?.role === "guest" ? next() : needLogin(res));

// ------------------------------------------------------ staff passwords
let dummy;
function dummyHash() {
  dummy ||= bcrypt.hashSync(randomSecret(), 12);
  return dummy;
}

function builtInOwnerConfigured() {
  return Boolean(config.admin.passwordHash);
}

async function staffLogin(login, password) {
  if (typeof login !== "string" || typeof password !== "string" || !login || !password) return null;
  const name = login.trim().toLowerCase();
  // Built-in owner (from the server's settings file).
  if (builtInOwnerConfigured() && name === config.admin.username.toLowerCase()) {
    return (await bcrypt.compare(password, config.admin.passwordHash)) ? { userId: null, role: "owner" } : null;
  }
  const [[u]] = await pool.query(
    "SELECT * FROM users WHERE email = ? AND role IN ('owner','staff') AND active = 1",
    [name],
  );
  if (!u || !u.password_hash) {
    await bcrypt.compare(password, dummyHash()); // same timing whether or not the account exists
    return null;
  }
  return (await bcrypt.compare(password, u.password_hash)) ? { userId: u.id, role: u.role, mustChange: !!u.must_change_password } : null;
}

function temporaryPassword() {
  // Easy to read aloud and type: 3 groups of 4, no look-alike characters.
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(12);
  let out = "";
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 || i === 7) out += "-";
  }
  return out;
}

function checkNewPassword(pw) {
  if (typeof pw !== "string" || pw.length < 10) return "Use at least 10 characters.";
  if (pw.length > 200) return "That password is too long.";
  return null;
}

async function setPassword(userId, password, { mustChange = false } = {}) {
  const hash = await bcrypt.hash(password, 12);
  await pool.query("UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?", [hash, mustChange ? 1 : 0, userId]);
}

// ---------------------------------------------------- guest login links
async function createLoginLink(userId, purpose) {
  const secret = randomSecret();
  const minutes = purpose === "invite" ? INVITE_DAYS * 24 * 60 : LINK_MINUTES;
  await pool.query(
    "INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE)",
    [sha256(secret), userId, purpose, minutes],
  );
  return `${config.publicUrl}/account/login/${secret}`;
}

// Uses up a link. Returns the guest user, or null if it's invalid/expired/used.
async function redeemLoginLink(secret) {
  if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  const hash = sha256(secret);
  const [claim] = await pool.query(
    "UPDATE login_tokens SET used_at = UTC_TIMESTAMP() WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()",
    [hash],
  );
  if (claim.affectedRows !== 1) return null;
  const [[row]] = await pool.query(
    "SELECT u.* FROM login_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.active = 1 AND u.role = 'guest'",
    [hash],
  );
  return row || null;
}

module.exports = {
  COOKIE, isStaffRole, createSession, loadSession, destroySession, endUserSessions,
  requireStaff, requireOwner, requireGuest, builtInOwnerConfigured, staffLogin,
  temporaryPassword, checkNewPassword, setPassword, createLoginLink, redeemLoginLink,
};
