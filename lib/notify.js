// Sends guest emails and texts for reservation events, and logs every attempt
// in the messages table. Failures are logged, never thrown: a broken email or
// text must not break a booking.
const config = require("./config");
const { pool } = require("./db");
const { todayIn, addDays } = require("./dates");
const mailer = require("./mailer");
const sms = require("./sms");

const park = config.park;
const money = (c) => `$${(c / 100).toFixed(2)}`;
const shortDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

async function log(entry) {
  await pool.query("INSERT INTO messages SET ?", [{
    reservation_id: entry.reservationId || null,
    user_id: entry.userId || null,
    channel: entry.channel,
    kind: entry.kind,
    recipient: String(entry.recipient || "").slice(0, 254),
    status: entry.status,
    detail: entry.detail ? String(entry.detail).slice(0, 500) : null,
  }]).catch((e) => console.error("Could not log message:", e.message));
}

async function email(kind, to, fn, ids = {}) {
  if (!mailer.isConfigured()) return log({ ...ids, channel: "email", kind, recipient: to, status: "skipped", detail: "Email not set up" });
  try {
    await fn();
    await log({ ...ids, channel: "email", kind, recipient: to, status: "sent" });
  } catch (error) {
    console.error(`Email (${kind}) to ${to} failed:`, error.message);
    await log({ ...ids, channel: "email", kind, recipient: to, status: "failed", detail: error.message });
  }
}

// Texts a reservation's guest if they opted in. Returns true if sent.
async function text(kind, r, body) {
  const ids = { reservationId: r.id, userId: r.user_id };
  if (!r.sms_opt_in) return false;
  const to = sms.toE164(r.phone);
  if (!to) {
    await log({ ...ids, channel: "sms", kind, recipient: r.phone, status: "skipped", detail: "Not a textable number" });
    return false;
  }
  if (!sms.isConfigured()) {
    await log({ ...ids, channel: "sms", kind, recipient: to, status: "skipped", detail: "Texting not set up" });
    return false;
  }
  try {
    const sid = await sms.send(to, body);
    await log({ ...ids, channel: "sms", kind, recipient: to, status: "sent", detail: sid });
    return true;
  } catch (error) {
    console.error(`Text (${kind}) to ${to} failed:`, error.message);
    await log({ ...ids, channel: "sms", kind, recipient: to, status: "failed", detail: error.message });
    return false;
  }
}

// ------------------------------------------------------------- events
async function reservationConfirmed(r, view, manageUrl) {
  await email("confirmation", r.email, () => mailer.sendConfirmation(view, manageUrl), { reservationId: r.id, userId: r.user_id });
  const due = r.payment_method === "at_arrival" ? ` ${money(r.amount_cents)} due at check-in.` : "";
  await text("confirmation", r,
    `${park.name}: you're booked ${shortDate(r.arrival)}–${shortDate(r.departure)} (${r.code}).${due} Check-in 3pm, I-80 exit 257. Details: ${manageUrl} Reply STOP to opt out.`);
}

async function reservationCancelled(r, view) {
  await email("cancellation", r.email, () => mailer.sendCancellation(view), { reservationId: r.id, userId: r.user_id });
}

// Text the guest their site number (once per number; again if it changes).
async function siteAssigned(r) {
  if (!r.site_number || r.status !== "confirmed" || r.site_texted === r.site_number) return;
  if (r.departure <= todayIn(park.timeZone)) return;
  const sent = await text("site_assigned", r,
    `${park.name}: your site is #${r.site_number} for ${shortDate(r.arrival)}. Pull right in when you arrive! Questions: ${park.phone}`);
  if (sent) await pool.query("UPDATE reservations SET site_texted = ? WHERE id = ?", [r.site_number, r.id]);
}

// Day-before reminders, sent from 10 a.m. Central the day before arrival.
async function sendDueReminders(now = new Date()) {
  const today = todayIn(park.timeZone, now);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: park.timeZone, hour: "numeric", hourCycle: "h23" }).format(now));
  if (hour < 10 || hour >= 20) return 0;
  const [rows] = await pool.query(
    `SELECT * FROM reservations WHERE status = 'confirmed' AND arrival = ? AND reminder_sent_at IS NULL
       AND checked_in_at IS NULL AND sms_opt_in = 1`,
    [addDays(today, 1)],
  );
  let sent = 0;
  for (const r of rows) {
    // Claim it first so two app restarts can't both send.
    const [claim] = await pool.query("UPDATE reservations SET reminder_sent_at = UTC_TIMESTAMP() WHERE id = ? AND reminder_sent_at IS NULL", [r.id]);
    if (claim.affectedRows !== 1) continue;
    const site = r.site_number ? ` Your site: #${r.site_number}.` : "";
    const due = r.payment_method === "at_arrival" ? ` ${money(r.amount_cents)} due at check-in.` : "";
    const ok = await text("reminder", r,
      `${park.name}: see you tomorrow (${shortDate(r.arrival)})! Check-in from 3pm.${site}${due} I-80 exit 257, north 1/2 mile. ${park.phone}`);
    if (ok) sent += 1;
    else if (!sms.isConfigured()) await pool.query("UPDATE reservations SET reminder_sent_at = NULL WHERE id = ?", [r.id]);
  }
  return sent;
}

function startReminderTimer() {
  const run = () => sendDueReminders().catch((e) => console.error("Reminder run failed:", e.message));
  setTimeout(run, 30_000);
  return setInterval(run, 15 * 60_000);
}

module.exports = { reservationConfirmed, reservationCancelled, siteAssigned, sendDueReminders, startReminderTimer, email, log };
