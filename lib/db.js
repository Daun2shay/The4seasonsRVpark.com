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
  ];
  for (const [table, column, definition] of addColumns) {
    const [rows] = await pool.query(
      "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
      [table, column],
    );
    if (!rows.length) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  }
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
