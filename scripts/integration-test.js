// Integration test against a real MySQL database, with Stripe replaced by a
// fake. Uses dates ~300 days out and deletes everything it creates.
//   node scripts/integration-test.js        (with the app's DB_* settings)
const assert = require("node:assert/strict");
const path = require("path");

// ---- fake Stripe (must be in place before reservations.js loads)
const calls = { refunds: [], expired: [] };
let sessionSeq = 0;
const fakeStripe = {
  isConfigured: () => true,
  createCheckout: async ({ reservationId }) => ({ id: `cs_test_fake_${reservationId}_${++sessionSeq}`, url: "https://checkout.example/" }),
  retrieveSession: async () => ({ payment_status: "unpaid" }),
  expireSession: async (id) => { calls.expired.push(id); },
  refund: async (pi, amount) => { calls.refunds.push({ pi, amount }); return { id: `re_fake_${calls.refunds.length}` }; },
  verifyWebhook: () => { throw new Error("not used"); },
};
require.cache[path.join(__dirname, "..", "lib", "stripe.js")] = { id: "stripe", filename: "stripe", loaded: true, exports: fakeStripe };

const config = require("../lib/config");
const { pool, migrate } = require("../lib/db");
const { addDays, todayIn } = require("../lib/dates");
const R = require("../lib/reservations");

const created = [];
const today = todayIn(config.park.timeZone);
const night = addDays(today, 300);
const guest = { firstName: "Test", lastName: "Guest", email: "test@example.com", phone: "3085550100", agreePolicy: true };

async function insertConfirmed({ arrival, departure, sewer }) {
  const token = require("crypto").randomBytes(32).toString("base64url");
  const code = `T-${require("crypto").randomBytes(3).toString("hex")}`;
  const [r] = await pool.query(
    `INSERT INTO reservations (code, manage_token, status, first_name, last_name, email, phone, arrival, departure, nights,
      rig_length_ft, needs_sewer, rate_type, amount_cents, policy_accepted_at, stripe_payment_intent, confirmed_at)
     VALUES (?, ?, 'confirmed', 'Fill', 'Er', 'f@example.com', '1', ?, ?, 1, 30, ?, 'regular', 4000, UTC_TIMESTAMP(), 'pi_fake', UTC_TIMESTAMP())`,
    [code, token, arrival, departure, sewer ? 1 : 0],
  );
  created.push(r.insertId);
  return r.insertId;
}

const book = (overrides) => R.createReservation({
  arrival: night, departure: addDays(night, 1), rigLengthFt: 40, needsSewer: true, rateType: "regular", ...guest, ...overrides,
});

async function lastPending() {
  const [[row]] = await pool.query("SELECT * FROM reservations WHERE email = 'test@example.com' ORDER BY id DESC LIMIT 1");
  created.push(row.id);
  return row;
}

async function run() {
  await migrate();
  let step = "";
  const ok = (name) => console.log(`  ✔ ${name}`);
  try {
    step = "booking creates a pending hold, payment confirms it";
    await book();
    let r = await lastPending();
    assert.equal(r.status, "pending");
    assert.ok(r.hold_expires_at);
    assert.equal(r.amount_cents, 4000);
    r = await R.confirmFromSession({ payment_status: "paid", metadata: { reservation_id: String(r.id) }, id: r.stripe_session_id, payment_intent: "pi_test_1", amount_total: 4000 });
    assert.equal(r.status, "confirmed");
    assert.equal(r.stripe_payment_intent, "pi_test_1");
    ok(step);

    step = "confirming twice is harmless";
    const again = await R.confirmFromSession({ payment_status: "paid", metadata: { reservation_id: String(r.id) }, id: r.stripe_session_id, payment_intent: "pi_test_1", amount_total: 4000 });
    assert.equal(again.status, "confirmed");
    ok(step);

    step = "early guest cancel refunds in full";
    const cancelled = await R.cancel(r, { by: "guest", refund: "policy" });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.refund_cents, 4000);
    assert.deepEqual(calls.refunds.at(-1), { pi: "pi_test_1", amount: 4000 });
    ok(step);

    step = "cancelling twice is refused (no double refund)";
    await assert.rejects(R.cancel(cancelled, { by: "guest" }), /not active/);
    assert.equal(calls.refunds.length, 1);
    ok(step);

    step = "late guest cancel (inside 24h) gives no refund";
    const lateId = await insertConfirmed({ arrival: today, departure: addDays(today, 2), sewer: true });
    const late = await R.cancel(await R.findById(lateId), { by: "guest", refund: "policy" });
    assert.equal(late.status, "cancelled");
    assert.equal(late.refund_cents, 0);
    assert.equal(calls.refunds.length, 1);
    ok(step);

    step = "admin can override with a full refund";
    const adminId = await insertConfirmed({ arrival: today, departure: addDays(today, 1), sewer: false });
    const adm = await R.cancel(await R.findById(adminId), { by: "admin", refund: "full" });
    assert.equal(adm.refund_cents, 4000);
    ok(step);

    step = "35 sewer guests fill the sewer sites; non-sewer still bookable";
    for (let i = 0; i < 35; i++) await insertConfirmed({ arrival: night, departure: addDays(night, 1), sewer: true });
    await assert.rejects(book({ needsSewer: true }), (e) => e.status === 409 && e.extra.fullNights.includes(night));
    const q = await R.getQuote({ arrival: night, departure: addDays(night, 1), rigLengthFt: 40, needsSewer: false, rateType: "regular" });
    assert.equal(q.available, true);
    ok(step);

    step = "38 total fills the park; a stay overlapping that night is refused";
    for (let i = 0; i < 3; i++) await insertConfirmed({ arrival: night, departure: addDays(night, 1), sewer: false });
    await assert.rejects(book({ needsSewer: false, arrival: addDays(night, -2), departure: addDays(night, 2) }), (e) => e.status === 409);
    const q2 = await R.getQuote({ arrival: addDays(night, 1), departure: addDays(night, 3), rigLengthFt: 40, needsSewer: true, rateType: "regular" });
    assert.equal(q2.available, true, "the next night is open again");
    ok(step);

    step = "two guests racing for the last site: exactly one wins";
    const night2 = addDays(night, 10);
    for (let i = 0; i < 37; i++) await insertConfirmed({ arrival: night2, departure: addDays(night2, 1), sewer: false });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => book({ arrival: night2, departure: addDays(night2, 1), needsSewer: false })));
    const [pend] = await pool.query("SELECT id FROM reservations WHERE email = 'test@example.com' AND arrival = ? AND status = 'pending'", [night2]);
    pend.forEach((p) => created.push(p.id));
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(pend.length, 1);
    ok(step);

    step = "abandoning checkout releases the held site";
    const held = await R.findById(pend[0].id);
    const released = await R.cancel(held, { by: "guest" });
    assert.equal(released.status, "expired");
    assert.ok(calls.expired.includes(held.stripe_session_id));
    await book({ arrival: night2, departure: addDays(night2, 1), needsSewer: false });
    await lastPending();
    ok(step);

    step = "pay-at-check-in mode (no Stripe keys): booked right away, nothing charged";
    fakeStripe.isConfigured = () => false;
    const night3 = addDays(night, 20);
    const res = await book({ arrival: night3, departure: addDays(night3, 2), needsSewer: false });
    assert.match(res.reservationUrl, /^\/reservation\/[A-Za-z0-9_-]{43}\?new=1$/);
    const req = await lastPending();
    assert.equal(req.status, "confirmed");
    assert.equal(req.payment_method, "at_arrival");
    assert.equal(req.hold_expires_at, null);
    assert.equal(req.stripe_session_id, null);
    assert.equal(R.publicView(req).cancelRefundCents, 0);
    ok(step);

    step = "pay-at-check-in reservations count toward the 38 sites";
    for (let i = 0; i < 37; i++) await insertConfirmed({ arrival: night3, departure: addDays(night3, 1), sewer: false });
    await assert.rejects(book({ arrival: night3, departure: addDays(night3, 1), needsSewer: false }), (e) => e.status === 409);
    ok(step);

    step = "cancelling a pay-at-check-in reservation never calls Stripe";
    const refundsBefore = calls.refunds.length;
    const c1 = await R.cancel(req, { by: "guest", refund: "policy" });
    assert.equal(c1.status, "cancelled");
    assert.equal(c1.refund_cents, 0);
    assert.equal(calls.refunds.length, refundsBefore);
    ok(step);

    step = "admin 'full refund' on a pay-at-check-in reservation still refunds nothing";
    await book({ arrival: addDays(night3, 5), departure: addDays(night3, 6), needsSewer: true });
    const req2 = await lastPending();
    const c2 = await R.cancel(req2, { by: "admin", refund: "full" });
    assert.equal(c2.refund_cents, 0);
    assert.equal(calls.refunds.length, refundsBefore);
    fakeStripe.isConfigured = () => true;
    ok(step);

    console.log("\nAll integration checks passed.");
  } catch (error) {
    console.error(`\n✘ FAILED: ${step}\n`, error);
    process.exitCode = 1;
  } finally {
    const [extra] = await pool.query("SELECT id FROM reservations WHERE email = 'test@example.com'");
    const ids = [...new Set([...created, ...extra.map((e) => e.id)])];
    if (ids.length) await pool.query("DELETE FROM reservations WHERE id IN (?)", [ids]);
    console.log(`Cleaned up ${ids.length} test reservations.`);
    await pool.end();
  }
}

run();
