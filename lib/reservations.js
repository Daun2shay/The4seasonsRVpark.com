const crypto = require("crypto");
const config = require("./config");
const { pool, withBookingLock } = require("./db");
const { isValidDate, addDays, nightsBetween, todayIn, zonedTime } = require("./dates");
const { RATES, quote } = require("./pricing");
const { fullNights } = require("./availability");
const stripe = require("./stripe");
const notify = require("./notify");
const { BookingError } = require("./errors");

// ------------------------------------------------------------- validation
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function cleanText(v, max) {
  return typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

function validateStay({ arrival, departure, rigLengthFt, needsSewer, rateType }) {
  const p = config.park;
  if (!isValidDate(arrival) || !isValidDate(departure)) throw new BookingError("Please choose your arrival and departure dates.");
  const today = todayIn(p.timeZone);
  if (arrival < today) throw new BookingError("Arrival date can't be in the past.");
  if (arrival > addDays(today, p.bookingWindowDays)) throw new BookingError(`Online booking is open up to ${p.bookingWindowDays} days ahead. Please call for later dates.`);
  const nights = nightsBetween(arrival, departure);
  if (nights < 1) throw new BookingError("Departure must be after arrival.");
  if (nights > p.maxNights) throw new BookingError(`Online booking is limited to ${p.maxNights} nights. Please call for longer stays.`);
  const rig = Number(rigLengthFt);
  if (!Number.isInteger(rig) || rig < p.minRigLengthFt) throw new BookingError("Please enter your rig length in whole feet.");
  if (rig > p.maxRigLengthFt) throw new BookingError(`Our pull-thru sites fit rigs up to ${p.maxRigLengthFt} ft. Please call us about longer rigs.`);
  if (typeof needsSewer !== "boolean") throw new BookingError("Please tell us whether you need a sewer hookup.");
  if (!RATES[rateType]) throw new BookingError("Please choose a rate.");
  return { arrival, departure, nights, rigLengthFt: rig, needsSewer, rateType };
}

function validateGuest(body) {
  const firstName = cleanText(body.firstName, 80);
  const lastName = cleanText(body.lastName, 80);
  const email = cleanText(body.email, 254).toLowerCase();
  const phoneDigits = String(body.phone || "").replace(/\D/g, "");
  const guestNotes = cleanText(body.notes, 500) || null;
  if (!firstName || !lastName) throw new BookingError("Please enter your first and last name.");
  if (!EMAIL_RE.test(email)) throw new BookingError("Please enter a valid email address.");
  if (phoneDigits.length < 10 || phoneDigits.length > 15) throw new BookingError("Please enter a valid phone number.");
  if (body.agreePolicy !== true) throw new BookingError("Please accept the cancellation policy.");
  const phone = phoneDigits.length === 10
    ? `(${phoneDigits.slice(0, 3)}) ${phoneDigits.slice(3, 6)}-${phoneDigits.slice(6)}`
    : `+${phoneDigits}`;
  return { firstName, lastName, email, phone, guestNotes, smsOptIn: body.smsOptIn === true };
}

// ---------------------------------------------------------------- helpers
// "pay": guests pay in full online (Stripe keys set).
// "request": no online payment; the site is held and paid at check-in.
function bookingMode() {
  return stripe.isConfigured() ? "pay" : "request";
}

function freeCancelUntil(arrival) {
  const checkIn = zonedTime(arrival, config.park.checkInTime, config.park.timeZone);
  return new Date(checkIn.getTime() - config.park.freeCancelHours * 3600000);
}

function newCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let s = "";
  for (const b of crypto.randomBytes(6)) s += alphabet[b % alphabet.length];
  return `4S-${s}`;
}

function publicView(r, now = new Date()) {
  const until = freeCancelUntil(r.arrival);
  const canCancel = r.status === "confirmed" && r.departure > todayIn(config.park.timeZone, now);
  return {
    code: r.code,
    status: r.status,
    firstName: r.first_name,
    lastName: r.last_name,
    email: r.email,
    phone: r.phone,
    arrival: r.arrival,
    departure: r.departure,
    nights: r.nights,
    rigLengthFt: r.rig_length_ft,
    needsSewer: !!r.needs_sewer,
    rateType: r.rate_type,
    rateLabel: RATES[r.rate_type].label,
    amountCents: r.amount_cents,
    paymentMethod: r.payment_method || "stripe",
    refundCents: r.refund_cents,
    freeCancelUntil: until.toISOString(),
    canCancel,
    cancelRefundCents: canCancel && now < until && r.payment_method !== "at_arrival" ? r.amount_cents : 0,
    cancelledAt: r.cancelled_at,
    siteNumber: r.status === "confirmed" ? r.site_number : null,
    checkedIn: !!r.checked_in_at,
    smsOptIn: !!r.sms_opt_in,
  };
}

async function findByToken(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [rows] = await pool.query("SELECT * FROM reservations WHERE manage_token = ?", [token]);
  return rows[0] || null;
}

async function findById(id) {
  const [rows] = await pool.query("SELECT * FROM reservations WHERE id = ?", [id]);
  return rows[0] || null;
}

// ------------------------------------------------------------------ quote
async function getQuote(input) {
  const stay = validateStay(input);
  const price = quote(stay.arrival, stay.departure, stay.rateType);
  const full = await fullNights(pool, stay.arrival, stay.departure, stay.needsSewer);
  return {
    ...stay,
    totalCents: price.totalCents,
    rateLabel: price.label,
    breakdown: price.breakdown,
    available: full.length === 0,
    fullNights: full,
    freeCancelUntil: freeCancelUntil(stay.arrival).toISOString(),
  };
}

// ------------------------------------------------------------ create/book
// options.userId: the logged-in guest (or the guest account staff picked).
// options.by: "staff" when booked from the admin page (no policy checkbox).
async function createReservation(body, options = {}) {
  const mode = bookingMode();
  const stay = validateStay({
    arrival: body.arrival,
    departure: body.departure,
    rigLengthFt: body.rigLengthFt,
    needsSewer: body.needsSewer,
    rateType: body.rateType,
  });
  const guest = validateGuest(options.by === "staff" ? { ...body, agreePolicy: true } : body);
  // Staff bookings (phone/walk-in) are always paid at check-in.
  const payMode = options.by === "staff" ? "request" : mode;
  const price = quote(stay.arrival, stay.departure, stay.rateType);
  const token = crypto.randomBytes(32).toString("base64url");
  const code = newCode();

  // Check room and take the site in one locked step. Online payment: held
  // as 'pending' while the guest is on Stripe. Pay at check-in: booked now.
  const id = await withBookingLock(async (conn) => {
    const full = await fullNights(conn, stay.arrival, stay.departure, stay.needsSewer);
    if (full.length) {
      throw new BookingError("Sorry, we're full on some of those nights.", 409, { fullNights: full });
    }
    const atArrival = payMode === "request";
    let userId = options.userId || null;
    if (!userId) {
      const [[u]] = await conn.query("SELECT id FROM users WHERE email = ? AND role = 'guest' AND active = 1", [guest.email]);
      userId = u?.id || null;
    }
    const [result] = await conn.query(
      `INSERT INTO reservations
        (user_id, sms_opt_in, code, manage_token, status, first_name, last_name, email, phone, arrival, departure, nights,
         rig_length_ft, needs_sewer, rate_type, amount_cents, payment_method, guest_notes, policy_accepted_at,
         hold_expires_at, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(),
               ${atArrival ? "NULL, UTC_TIMESTAMP()" : "UTC_TIMESTAMP() + INTERVAL ? MINUTE, NULL"})`,
      [userId, guest.smsOptIn ? 1 : 0, code, token, atArrival ? "confirmed" : "pending", guest.firstName, guest.lastName, guest.email, guest.phone,
        stay.arrival, stay.departure, stay.nights, stay.rigLengthFt, stay.needsSewer ? 1 : 0, stay.rateType,
        price.totalCents, atArrival ? "at_arrival" : "stripe", guest.guestNotes,
        ...(atArrival ? [] : [config.park.holdMinutes])],
    );
    return result.insertId;
  });

  if (payMode === "request") {
    const r = await findById(id);
    notify.reservationConfirmed(r, publicView(r), manageUrl(r)).catch((e) => console.error("Notify failed:", e.message));
    return { id, code, reservationUrl: `/reservation/${token}?new=1` };
  }

  try {
    const session = await stripe.createCheckout({
      reservationId: id,
      code,
      token,
      email: guest.email,
      amountCents: price.totalCents,
      description: `${stay.nights} night${stay.nights === 1 ? "" : "s"}, ${stay.arrival} to ${stay.departure} (${price.label})`,
    });
    await pool.query("UPDATE reservations SET stripe_session_id = ? WHERE id = ?", [session.id, id]);
    return { checkoutUrl: session.url };
  } catch (error) {
    await pool.query("UPDATE reservations SET status = 'expired', hold_expires_at = NULL WHERE id = ?", [id]);
    console.error("Stripe checkout failed:", error.message);
    throw new BookingError("We couldn't start the payment. Please try again or call us.", 502);
  }
}

// Marks a reservation paid from a Stripe Checkout Session. Safe to call more than once.
async function confirmFromSession(session) {
  if (session.payment_status !== "paid") return null;
  const id = Number(session.metadata?.reservation_id);
  if (!id) return null;
  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const [result] = await pool.query(
    `UPDATE reservations
       SET status = 'confirmed', confirmed_at = UTC_TIMESTAMP(), hold_expires_at = NULL,
           stripe_payment_intent = ?
     WHERE id = ? AND stripe_session_id = ? AND status IN ('pending', 'expired')`,
    [paymentIntent, id, session.id],
  );
  const r = await findById(id);
  if (result.affectedRows === 1 && r) {
    if (session.amount_total !== r.amount_cents) {
      console.error(`Reservation ${r.code}: paid ${session.amount_total} but expected ${r.amount_cents}`);
    }
    notify.reservationConfirmed(r, publicView(r), manageUrl(r)).catch((e) => console.error("Notify failed:", e.message));
  }
  return r;
}

async function expireFromSession(session) {
  const id = Number(session.metadata?.reservation_id);
  if (!id) return;
  await pool.query(
    "UPDATE reservations SET status = 'expired', hold_expires_at = NULL WHERE id = ? AND stripe_session_id = ? AND status = 'pending'",
    [id, session.id],
  );
}

// When the guest comes back from Stripe before the webhook arrives.
async function refreshPending(r) {
  if (r.status !== "pending" || !r.stripe_session_id || !stripe.isConfigured()) return r;
  try {
    const session = await stripe.retrieveSession(r.stripe_session_id);
    if (session.payment_status === "paid") return (await confirmFromSession(session)) || r;
  } catch (error) {
    console.error("Stripe lookup failed:", error.message);
  }
  return r;
}

function manageUrl(r) {
  return `${config.publicUrl}/reservation/${r.manage_token}`;
}

// --------------------------------------------------------------- cancel
// refund: "policy" (guest: full refund only before the free-cancel cutoff),
// "full" or "none" (admin's choice).
async function cancel(r, { by, refund = "policy" }) {
  if (r.status === "pending") {
    if (r.stripe_session_id && stripe.isConfigured()) {
      await stripe.expireSession(r.stripe_session_id).catch(() => {});
    }
    await pool.query("UPDATE reservations SET status = 'expired', hold_expires_at = NULL WHERE id = ? AND status = 'pending'", [r.id]);
    return findById(r.id);
  }
  if (r.status !== "confirmed") throw new BookingError("This reservation is not active.", 409);
  if (by === "guest" && r.departure <= todayIn(config.park.timeZone)) {
    throw new BookingError("This stay has already ended.", 409);
  }

  let refundCents = 0;
  if (r.payment_method === "at_arrival") refundCents = 0; // nothing was paid online
  else if (refund === "full") refundCents = r.amount_cents;
  else if (refund === "policy") refundCents = new Date() < freeCancelUntil(r.arrival) ? r.amount_cents : 0;

  // Claim the cancellation first so a double click can't refund twice.
  const [claim] = await pool.query(
    `UPDATE reservations SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), cancelled_by = ?
     WHERE id = ? AND status = 'confirmed'`,
    [by, r.id],
  );
  if (claim.affectedRows !== 1) throw new BookingError("This reservation was already changed.", 409);

  if (refundCents > 0) {
    try {
      const result = await stripe.refund(r.stripe_payment_intent, refundCents, r.id);
      await pool.query("UPDATE reservations SET refund_cents = ?, stripe_refund_id = ? WHERE id = ?", [refundCents, result.id, r.id]);
    } catch (error) {
      console.error(`Refund failed for ${r.code}:`, error.message);
      await pool.query(
        "UPDATE reservations SET admin_notes = CONCAT(COALESCE(admin_notes, ''), ?) WHERE id = ?",
        [`\n[${new Date().toISOString()}] Automatic refund of $${(refundCents / 100).toFixed(2)} FAILED: ${error.message}. Refund it in Stripe.`, r.id],
      );
      refundCents = 0;
    }
  }
  const updated = await findById(r.id);
  notify.reservationCancelled(updated, publicView(updated)).catch((e) => console.error("Notify failed:", e.message));
  return updated;
}

module.exports = {
  bookingMode, BookingError, getQuote, createReservation, confirmFromSession, expireFromSession, refreshPending,
  findByToken, findById, cancel, publicView, freeCancelUntil, validateStay, validateGuest, manageUrl,
};
