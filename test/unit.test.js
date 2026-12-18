// Unit tests that need no database: pricing, dates, cancellation cutoff, validation.
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
process.env.DB_NAME ||= "test";
const test = require("node:test");
const assert = require("node:assert/strict");
const { quote, regularPrice } = require("../lib/pricing");
const { zonedTime, nightsBetween, addDays, eachNight, isValidDate, todayIn } = require("../lib/dates");
const R = require("../lib/reservations");

test("regular pricing uses the cheapest mix of nightly, weekly, monthly", () => {
  assert.equal(regularPrice(1), 4000);
  assert.equal(regularPrice(4), 16000);
  assert.equal(regularPrice(5), 18000); // 5 nights = cheaper as a week
  assert.equal(regularPrice(7), 18000);
  assert.equal(regularPrice(8), 22000);
  assert.equal(regularPrice(14), 36000);
  assert.equal(regularPrice(21), 54000);
  assert.equal(regularPrice(22), 55000); // a month beats 3 weeks + 1 night
  assert.equal(regularPrice(30), 55000);
  assert.equal(regularPrice(31), 59000);
  assert.equal(regularPrice(60), 110000);
});

test("membership rates are nightly but never more than regular", () => {
  assert.equal(quote(3, "passport_america").totalCents, 6000);
  assert.equal(quote(3, "coast_to_coast").totalCents, 9600);
  assert.equal(quote(30, "coast_to_coast").totalCents, 55000); // capped at regular monthly
  assert.throws(() => quote(3, "bogus"));
});

test("date helpers", () => {
  assert.equal(nightsBetween("2027-02-27", "2027-03-02"), 3);
  assert.equal(addDays("2027-12-31", 1), "2028-01-01");
  assert.deepEqual(eachNight("2027-01-30", "2027-02-02"), ["2027-01-30", "2027-01-31", "2027-02-01"]);
  assert.ok(isValidDate("2028-02-29"));
  assert.ok(!isValidDate("2027-02-29"));
  assert.ok(!isValidDate("2027-1-5"));
  assert.match(todayIn("America/Chicago"), /^\d{4}-\d{2}-\d{2}$/);
});

test("3 p.m. Central converts correctly in winter (CST) and summer (CDT)", () => {
  assert.equal(zonedTime("2027-01-15", "15:00", "America/Chicago").toISOString(), "2027-01-15T21:00:00.000Z");
  assert.equal(zonedTime("2027-07-15", "15:00", "America/Chicago").toISOString(), "2027-07-15T20:00:00.000Z");
  // DST starts 2027-03-14; 3 p.m. that day is CDT.
  assert.equal(zonedTime("2027-03-14", "15:00", "America/Chicago").toISOString(), "2027-03-14T20:00:00.000Z");
});

test("free cancellation ends 24 hours before 3 p.m. check-in", () => {
  assert.equal(R.freeCancelUntil("2027-01-15").toISOString(), "2027-01-14T21:00:00.000Z");
  // Across the DST change: arrival Mar 15 3 p.m. CDT -> cutoff Mar 14 20:00Z.
  assert.equal(R.freeCancelUntil("2027-03-15").toISOString(), "2027-03-14T20:00:00.000Z");
});

test("guest refund follows the policy", () => {
  const base = {
    code: "4S-TEST", status: "confirmed", first_name: "A", last_name: "B", email: "a@b.co", phone: "1",
    arrival: "2027-01-15", departure: "2027-01-17", nights: 2, rig_length_ft: 40, needs_sewer: 1,
    rate_type: "regular", amount_cents: 8000, refund_cents: 0, cancelled_at: null,
  };
  const early = R.publicView(base, new Date("2027-01-14T20:59:00Z"));
  assert.equal(early.canCancel, true);
  assert.equal(early.cancelRefundCents, 8000);
  const late = R.publicView(base, new Date("2027-01-14T21:01:00Z"));
  assert.equal(late.canCancel, true);
  assert.equal(late.cancelRefundCents, 0);
});

test("pay-at-check-in reservations never show a refund", () => {
  const r = {
    code: "4S-TEST", status: "confirmed", first_name: "A", last_name: "B", email: "a@b.co", phone: "1",
    arrival: "2027-01-15", departure: "2027-01-17", nights: 2, rig_length_ft: 40, needs_sewer: 0,
    rate_type: "regular", amount_cents: 8000, payment_method: "at_arrival", refund_cents: 0, cancelled_at: null,
  };
  const v = R.publicView(r, new Date("2027-01-10T12:00:00Z"));
  assert.equal(v.paymentMethod, "at_arrival");
  assert.equal(v.canCancel, true);
  assert.equal(v.cancelRefundCents, 0);
});

test("stay validation", () => {
  const today = todayIn("America/Chicago");
  const ok = { arrival: addDays(today, 3), departure: addDays(today, 5), rigLengthFt: 42, needsSewer: true, rateType: "regular" };
  assert.equal(R.validateStay(ok).nights, 2);
  assert.throws(() => R.validateStay({ ...ok, arrival: addDays(today, -1) }), /past/);
  assert.throws(() => R.validateStay({ ...ok, departure: ok.arrival }), /after arrival/);
  assert.throws(() => R.validateStay({ ...ok, rigLengthFt: 101 }), /100 ft/);
  assert.throws(() => R.validateStay({ ...ok, rigLengthFt: 40.5 }), /whole feet/);
  assert.throws(() => R.validateStay({ ...ok, needsSewer: "yes" }), /sewer/);
  assert.throws(() => R.validateStay({ ...ok, arrival: addDays(today, 400), departure: addDays(today, 401) }), /365 days/);
  assert.throws(() => R.validateStay({ ...ok, departure: addDays(today, 200) }), /180 nights/);
});

test("guest validation", () => {
  const g = { firstName: " Jo ", lastName: "Smith", email: "JO@Example.com", phone: "308-555-0100", agreePolicy: true };
  const v = R.validateGuest(g);
  assert.equal(v.firstName, "Jo");
  assert.equal(v.email, "jo@example.com");
  assert.equal(v.phone, "(308) 555-0100");
  assert.throws(() => R.validateGuest({ ...g, email: "nope" }), /email/);
  assert.throws(() => R.validateGuest({ ...g, phone: "123" }), /phone/);
  assert.throws(() => R.validateGuest({ ...g, agreePolicy: "true" }), /policy/);
});
