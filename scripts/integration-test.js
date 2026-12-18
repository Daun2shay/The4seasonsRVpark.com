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

// ---- fake Twilio: records texts instead of sending them
const texts = [];
const realSms = require("../lib/sms");
const fakeSms = { ...realSms, isConfigured: () => true, send: async (to, body) => { texts.push({ to, body }); return `SM_fake_${texts.length}`; } };
require.cache[path.join(__dirname, "..", "lib", "sms.js")].exports = fakeSms;

const config = require("../lib/config");
const { pool, migrate } = require("../lib/db");
const { addDays, todayIn } = require("../lib/dates");
const R = require("../lib/reservations");
const users = require("../lib/users");
const auth = require("../lib/auth");
const notify = require("../lib/notify");
const stats = require("../lib/stats");
const sites = require("../lib/sites");
const ACCT = "acct-test@example.com";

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

    // ------------------------------------------------ accounts & texts
    fakeStripe.isConfigured = () => false;
    const night4 = addDays(night, 40);

    step = "staff makes a guest account; earlier bookings with that email join it";
    const early = await R.createReservation({ arrival: night4, departure: addDays(night4, 2), rigLengthFt: 35, needsSewer: false, rateType: "regular",
      ...guest, email: ACCT, agreePolicy: true });
    const [[earlyRow]] = await pool.query("SELECT * FROM reservations WHERE code = ?", [early.code]);
    created.push(earlyRow.id);
    assert.equal(earlyRow.user_id, null);
    const acct = await users.create({ role: "guest", email: ACCT.toUpperCase(), firstName: "Acct", lastName: "Test", phone: "308-555-0101", smsOptIn: true });
    assert.equal(acct.email, ACCT);
    assert.equal(acct.phone, "(308) 555-0101");
    const [[linked]] = await pool.query("SELECT user_id FROM reservations WHERE id = ?", [earlyRow.id]);
    assert.equal(linked.user_id, acct.id);
    await assert.rejects(users.create({ role: "guest", email: ACCT, firstName: "A", lastName: "B" }), /already an account/);
    ok(step);

    step = "guest login link works exactly once";
    const url = await auth.createLoginLink(acct.id, "login");
    const secret = url.split("/").pop();
    const who = await auth.redeemLoginLink(secret);
    assert.equal(who.id, acct.id);
    assert.equal(await auth.redeemLoginLink(secret), null);
    assert.equal(await auth.redeemLoginLink("x".repeat(43)), null);
    ok(step);

    step = "a guest's new booking is tied to their account and texted (opted in)";
    texts.length = 0;
    const mine = await R.createReservation({ arrival: addDays(night4, 5), departure: addDays(night4, 7), rigLengthFt: 35, needsSewer: true, rateType: "regular",
      ...guest, email: ACCT, phone: "3085550101", agreePolicy: true, smsOptIn: true }, { userId: acct.id });
    let [[mineRow]] = await pool.query("SELECT * FROM reservations WHERE code = ?", [mine.code]);
    created.push(mineRow.id);
    assert.equal(mineRow.user_id, acct.id);
    assert.equal(mineRow.sms_opt_in, 1);
    await new Promise((r) => setTimeout(r, 300)); // notify runs in the background
    assert.equal(texts.length, 1);
    assert.equal(texts[0].to, "+13085550101");
    assert.match(texts[0].body, /you're booked/);
    const [[logged]] = await pool.query("SELECT * FROM messages WHERE reservation_id = ? AND channel = 'sms'", [mineRow.id]);
    assert.equal(logged.status, "sent");
    ok(step);

    step = "no texts without opt-in";
    texts.length = 0;
    const quiet = await R.createReservation({ arrival: addDays(night4, 5), departure: addDays(night4, 6), rigLengthFt: 35, needsSewer: true, rateType: "regular",
      ...guest, agreePolicy: true });
    const [[quietRow]] = await pool.query("SELECT * FROM reservations WHERE code = ?", [quiet.code]);
    created.push(quietRow.id);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(texts.length, 0);
    ok(step);

    step = "assigning a site texts it once; changing it texts again";
    await pool.query("UPDATE reservations SET site_number = '12' WHERE id = ?", [mineRow.id]);
    await notify.siteAssigned(await R.findById(mineRow.id));
    await notify.siteAssigned(await R.findById(mineRow.id));
    assert.equal(texts.length, 1);
    assert.match(texts[0].body, /site is #12/);
    await pool.query("UPDATE reservations SET site_number = '14' WHERE id = ?", [mineRow.id]);
    await notify.siteAssigned(await R.findById(mineRow.id));
    assert.equal(texts.length, 2);
    ok(step);

    step = "day-before reminder goes out once, from 10 a.m. Central";
    const remindDay = addDays(today, 1);
    const [ins] = await pool.query(
      `INSERT INTO reservations (code, manage_token, status, first_name, last_name, email, phone, sms_opt_in, arrival, departure, nights,
        rig_length_ft, needs_sewer, rate_type, amount_cents, payment_method, policy_accepted_at, confirmed_at)
       VALUES ('T-REMIND', ?, 'confirmed', 'Rem', 'Inder', 'test@example.com', '(308) 555-0102', 1, ?, ?, 1, 30, 1, 'regular', 4000, 'at_arrival', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [require("crypto").randomBytes(32).toString("base64url"), remindDay, addDays(remindDay, 1)],
    );
    created.push(ins.insertId);
    texts.length = 0;
    const tenAm = new Date(`${today}T16:30:00Z`); // 10:30/11:30 a.m. Central
    const early7 = new Date(`${today}T12:00:00Z`); // 6/7 a.m. Central
    assert.equal(await notify.sendDueReminders(early7), 0);
    await notify.sendDueReminders(tenAm);
    await notify.sendDueReminders(tenAm);
    const mineTexts = texts.filter((t) => t.to === "+13085550102");
    assert.equal(mineTexts.length, 1);
    assert.match(mineTexts[0].body, /see you tomorrow/);
    assert.match(mineTexts[0].body, /\$40\.00 due at check-in/);
    ok(step);

    step = "staff login: temporary password, must change, wrong password refused";
    const staffUser = await users.create({ role: "staff", email: "staff-test@example.com", firstName: "Front", lastName: "Desk" });
    const temp = auth.temporaryPassword();
    assert.match(temp, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    await auth.setPassword(staffUser.id, temp, { mustChange: true });
    const login = await auth.staffLogin("Staff-Test@example.com", temp);
    assert.deepEqual(login, { userId: staffUser.id, role: "staff", mustChange: true });
    assert.equal(await auth.staffLogin("staff-test@example.com", "wrong-password"), null);
    assert.equal(await auth.staffLogin(ACCT, "anything"), null); // guests can't password-login
    await users.update(staffUser.id, { active: false });
    assert.equal(await auth.staffLogin("staff-test@example.com", temp), null);
    ok(step);

    step = "check-in and stats";
    await pool.query("UPDATE reservations SET checked_in_at = UTC_TIMESTAMP(), checked_in_by = 'test' WHERE id = ?", [mineRow.id]);
    const month = night4.slice(0, 7);
    const st = await stats.summary(pool, { fromMonth: month, toMonth: addDays(night4, 10).slice(0, 7) });
    assert.ok(st.totals.siteNights >= 5);
    assert.ok(st.totals.stays >= 3);
    assert.ok(st.monthly.length >= 1);
    assert.equal(st.monthly.reduce((a, m) => a + m.siteNights, 0), st.totals.siteNights);
    ok(step);

    step = "deleting a guest keeps their reservations but removes the account and logins";
    await auth.createLoginLink(acct.id, "login");
    await users.remove(acct.id);
    assert.equal(await users.findById(acct.id), null);
    const [[kept]] = await pool.query("SELECT status, user_id FROM reservations WHERE id = ?", [mineRow.id]);
    assert.equal(kept.status, "confirmed");
    assert.equal(kept.user_id, null);
    const [[tok]] = await pool.query("SELECT COUNT(*) AS n FROM login_tokens WHERE user_id = ?", [acct.id]);
    assert.equal(Number(tok.n), 0);
    ok(step);

    step = "site rules: 1-38 only, no sewer guests on 3-5, no double-booking a site";
    const n5 = addDays(night, 60);
    const mk = async (arrival, departure, needsSewer) => {
      const out = await R.createReservation({ arrival, departure, rigLengthFt: 40, needsSewer, rateType: "regular", ...guest, agreePolicy: true });
      const [[row]] = await pool.query("SELECT * FROM reservations WHERE code = ?", [out.code]);
      created.push(row.id);
      return row;
    };
    const a = await mk(n5, addDays(n5, 3), true);
    const b = await mk(addDays(n5, 2), addDays(n5, 5), false);
    const c = await mk(addDays(n5, 3), addDays(n5, 4), true);
    await assert.rejects(sites.checkAssignment(pool, a, "39"), /numbered 1 to 38/);
    await assert.rejects(sites.checkAssignment(pool, a, "4"), /no sewer/);
    await sites.checkAssignment(pool, b, "4"); // no-sewer guest is fine on 4
    await sites.checkAssignment(pool, a, "20");
    await pool.query("UPDATE reservations SET site_number = '20' WHERE id = ?", [a.id]);
    await assert.rejects(sites.checkAssignment(pool, b, "20"), /taken by/); // overlaps night 2
    await sites.checkAssignment(pool, c, "20"); // arrives on a's checkout day: OK
    const opts = await sites.optionsFor(pool, b);
    assert.equal(opts.length, 38);
    assert.equal(opts.find((o) => o.number === 20).free, false);
    assert.equal(opts.find((o) => o.number === 4).free, true);
    const optsA = await sites.optionsFor(pool, a);
    assert.deepEqual(optsA.filter((o) => !o.free).map((o) => o.number), [3, 4, 5]);
    assert.equal(sites.normalize(" #07 "), "7");
    ok(step);
    fakeStripe.isConfigured = () => true;

    console.log("\nAll integration checks passed.");
  } catch (error) {
    console.error(`\n✘ FAILED: ${step}\n`, error);
    process.exitCode = 1;
  } finally {
    const [extra] = await pool.query("SELECT id FROM reservations WHERE email IN ('test@example.com', ?)", [ACCT]);
    const ids = [...new Set([...created, ...extra.map((e) => e.id)])];
    if (ids.length) {
      await pool.query("DELETE FROM messages WHERE reservation_id IN (?)", [ids]);
      await pool.query("DELETE FROM reservations WHERE id IN (?)", [ids]);
    }
    const [testUsers] = await pool.query("SELECT id FROM users WHERE email IN (?, 'staff-test@example.com')", [ACCT]);
    const uids = testUsers.map((u) => u.id);
    if (uids.length) {
      await pool.query("DELETE FROM login_tokens WHERE user_id IN (?)", [uids]);
      await pool.query("DELETE FROM sessions WHERE user_id IN (?)", [uids]);
      await pool.query("DELETE FROM messages WHERE user_id IN (?)", [uids]);
      await pool.query("DELETE FROM users WHERE id IN (?)", [uids]);
    }
    console.log(`Cleaned up ${ids.length} test reservations.`);
    await pool.end();
  }
}

run();
