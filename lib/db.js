const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const config = require("./config");

const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 5,
  timezone: "Z",
  dateStrings: ["DATE"],
});

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");
  const statements = sql
    .split(/;\s*$/m)
    .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);
  for (const statement of statements) await pool.query(statement);

  // Columns added after the first release (CREATE TABLE IF NOT EXISTS
  // doesn't add columns to a table that already exists).
  const addColumns = [
    ["reservations", "payment_method", "ENUM('stripe','at_arrival') NOT NULL DEFAULT 'stripe' AFTER amount_cents"],
    ["reservations", "user_id", "INT UNSIGNED NULL AFTER id"],
    ["reservations", "sms_opt_in", "TINYINT(1) NOT NULL DEFAULT 0 AFTER phone"],
    ["reservations", "checked_in_at", "DATETIME NULL AFTER site_number"],
    ["reservations", "checked_in_by", "VARCHAR(120) NULL AFTER checked_in_at"],
    ["reservations", "reminder_sent_at", "DATETIME NULL AFTER checked_in_by"],
    ["reservations", "site_texted", "VARCHAR(10) NULL AFTER reminder_sent_at"],
  ];
  for (const [table, column, definition] of addColumns) {
    const [rows] = await pool.query(
      "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
      [table, column],
    );
    if (!rows.length) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  }
  const [idx] = await pool.query(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND INDEX_NAME = 'idx_user'",
  );
  if (!idx.length) await pool.query("ALTER TABLE reservations ADD KEY idx_user (user_id)");
  await pool.query("DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP()");
  await pool.query("DELETE FROM login_tokens WHERE expires_at < UTC_TIMESTAMP() - INTERVAL 1 DAY");
}

// Runs fn(conn) while holding a MySQL named lock, so two guests can't both
// book the last site on the same night.
async function withBookingLock(fn) {
  const conn = await pool.getConnection();
  try {
    const [[{ ok }]] = await conn.query("SELECT GET_LOCK('fourseasons_booking', 10) AS ok");
    if (ok !== 1) throw new Error("Could not get booking lock");
    try {
      return await fn(conn);
    } finally {
      await conn.query("SELECT RELEASE_LOCK('fourseasons_booking')");
    }
  } finally {
    conn.release();
  }
}

module.exports = { pool, migrate, withBookingLock };
