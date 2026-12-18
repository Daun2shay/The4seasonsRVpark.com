// User accounts (owners, staff, guests). Created from the admin page only.
const { pool } = require("./db");
const { BookingError } = require("./errors");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ROLES = ["owner", "staff", "guest"];

const clean = (v, max) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

function formatPhone(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 11 && d[0] === "1") return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length >= 11 && d.length <= 15) return `+${d}`;
  throw new BookingError("Please enter a valid phone number.");
}

function view(u) {
  return {
    id: u.id,
    role: u.role,
    email: u.email,
    firstName: u.first_name,
    lastName: u.last_name,
    phone: u.phone,
    rigLengthFt: u.rig_length_ft,
    needsSewer: u.needs_sewer === null ? null : !!u.needs_sewer,
    smsOptIn: !!u.sms_opt_in,
    active: !!u.active,
    hasPassword: !!u.password_hash,
    mustChangePassword: !!u.must_change_password,
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
  };
}

function validate(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.firstName !== undefined) {
    out.first_name = clean(body.firstName, 80);
    if (!out.first_name) throw new BookingError("Please enter a first name.");
  }
  if (!partial || body.lastName !== undefined) {
    out.last_name = clean(body.lastName, 80);
    if (!out.last_name) throw new BookingError("Please enter a last name.");
  }
  if (!partial || body.email !== undefined) {
    out.email = clean(body.email, 254).toLowerCase();
    if (!EMAIL_RE.test(out.email)) throw new BookingError("Please enter a valid email address.");
  }
  if (body.phone !== undefined) out.phone = formatPhone(body.phone);
  if (body.rigLengthFt !== undefined && body.rigLengthFt !== null && body.rigLengthFt !== "") {
    const rig = Number(body.rigLengthFt);
    if (!Number.isInteger(rig) || rig < 10 || rig > 100) throw new BookingError("Rig length must be 10–100 ft.");
    out.rig_length_ft = rig;
  } else if (body.rigLengthFt === null || body.rigLengthFt === "") {
    out.rig_length_ft = null;
  }
  if (body.needsSewer !== undefined) out.needs_sewer = body.needsSewer === null ? null : body.needsSewer ? 1 : 0;
  if (body.smsOptIn !== undefined) out.sms_opt_in = body.smsOptIn ? 1 : 0;
  return out;
}

async function findById(id) {
  const [[u]] = await pool.query("SELECT * FROM users WHERE id = ?", [id]);
  return u || null;
}

async function findByEmail(email) {
  const [[u]] = await pool.query("SELECT * FROM users WHERE email = ?", [String(email || "").trim().toLowerCase()]);
  return u || null;
}

async function list({ role, q } = {}) {
  const where = [];
  const args = [];
  if (role === "staff") where.push("role IN ('owner','staff')");
  else if (role === "guest") where.push("role = 'guest'");
  if (q) {
    where.push("(email LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR phone LIKE ?)");
    const like = `%${String(q).slice(0, 80).replace(/[%_\\]/g, "\\$&")}%`;
    args.push(like, like, like, like);
  }
  const [rows] = await pool.query(
    `SELECT u.*, (SELECT COUNT(*) FROM reservations r WHERE r.user_id = u.id AND r.status = 'confirmed') AS stays
     FROM users u ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY FIELD(role, 'owner', 'staff', 'guest'), last_name, first_name LIMIT 1000`,
    args,
  );
  return rows.map((u) => ({ ...view(u), stays: Number(u.stays) }));
}

async function create(body, createdBy) {
  const role = ROLES.includes(body.role) ? body.role : null;
  if (!role) throw new BookingError("Please choose a role.");
  const data = validate(body);
  if (await findByEmail(data.email)) throw new BookingError("There's already an account with that email.", 409);
  const cols = { ...data, role, created_by: createdBy || null };
  const [result] = await pool.query("INSERT INTO users SET ?", [cols]);
  if (role === "guest") await linkReservations(result.insertId, data.email);
  return findById(result.insertId);
}

async function update(id, body) {
  const data = validate(body, { partial: true });
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role)) throw new BookingError("Unknown role.");
    data.role = body.role;
  }
  if (body.active !== undefined) data.active = body.active ? 1 : 0;
  if (data.email) {
    const other = await findByEmail(data.email);
    if (other && other.id !== id) throw new BookingError("There's already an account with that email.", 409);
  }
  if (Object.keys(data).length) await pool.query("UPDATE users SET ? WHERE id = ?", [data, id]);
  const u = await findById(id);
  if (u?.role === "guest") await linkReservations(u.id, u.email);
  return u;
}

// Attach reservations booked with this email (before the account existed).
async function linkReservations(userId, email) {
  await pool.query("UPDATE reservations SET user_id = ? WHERE user_id IS NULL AND email = ?", [userId, email]);
}

async function activeOwnerCount() {
  const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1");
  return Number(n);
}

// Deletes an account for good. Its reservations stay (they're the park's
// records) but are no longer tied to an account.
async function remove(id) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE reservations SET user_id = NULL WHERE user_id = ?", [id]);
    await conn.query("UPDATE messages SET user_id = NULL WHERE user_id = ?", [id]);
    await conn.query("DELETE FROM login_tokens WHERE user_id = ?", [id]);
    await conn.query("DELETE FROM sessions WHERE user_id = ?", [id]);
    await conn.query("DELETE FROM users WHERE id = ?", [id]);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

module.exports = { remove, view, validate, findById, findByEmail, list, create, update, linkReservations, activeOwnerCount, formatPhone };
