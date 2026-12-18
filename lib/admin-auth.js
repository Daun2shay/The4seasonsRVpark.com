// Admin login: one account (ADMIN_USERNAME / ADMIN_PASSWORD_HASH, a bcrypt
// hash). The session is a signed, HttpOnly cookie, so nothing is stored.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const config = require("./config");

const COOKIE = "fs_admin";
const HOURS = 12;

function sign(value) {
  return crypto.createHmac("sha256", config.admin.sessionSecret).update(value).digest("base64url");
}

function isConfigured() {
  return Boolean(config.admin.passwordHash && config.admin.sessionSecret.length >= 32);
}

async function checkLogin(username, password) {
  if (!isConfigured() || typeof username !== "string" || typeof password !== "string") return false;
  const userOk = crypto.timingSafeEqual(
    crypto.createHash("sha256").update(username).digest(),
    crypto.createHash("sha256").update(config.admin.username).digest(),
  );
  const passOk = await bcrypt.compare(password, config.admin.passwordHash);
  return userOk && passOk;
}

function issueCookie(res) {
  const expires = Date.now() + HOURS * 3600000;
  const value = `${expires}.${sign(String(expires))}`;
  res.cookie(COOKIE, value, {
    httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: HOURS * 3600000,
  });
}

function clearCookie(res) {
  res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: "strict", path: "/" });
}

function readCookie(req) {
  const header = req.headers.cookie || "";
  const match = header.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!match) return false;
  const [expires, mac] = match.slice(COOKIE.length + 1).split(".");
  if (!expires || !mac || !isConfigured()) return false;
  const expected = sign(expires);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return false;
  return Number(expires) > Date.now();
}

function requireAdmin(req, res, next) {
  if (readCookie(req)) return next();
  res.status(401).json({ error: "Please log in." });
}

module.exports = { isConfigured, checkLogin, issueCookie, clearCookie, readCookie, requireAdmin };
