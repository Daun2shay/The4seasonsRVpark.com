// Business numbers for the admin Stats tab, from the reservations table only.
// Counts confirmed stays (cancelled ones are counted separately). Money is
// what guests owe/paid minus refunds, by the month the nights fall in.
const config = require("./config");
const { addDays, eachNight, todayIn } = require("./dates");
const { RATES } = require("./pricing");

const monthOf = (d) => d.slice(0, 7);

function monthsBetween(fromMonth, toMonth) {
  const out = [];
  let [y, m] = fromMonth.split("-").map(Number);
  const [ty, tm] = toMonth.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m === 13) { m = 1; y += 1; }
  }
  return out;
}

function daysInMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

// fromMonth/toMonth: "YYYY-MM" (inclusive). Defaults: last 11 months + next 3.
async function summary(db, { fromMonth, toMonth } = {}) {
  const today = todayIn(config.park.timeZone);
  const thisMonth = monthOf(today);
  fromMonth ||= shiftMonth(thisMonth, -11);
  toMonth ||= shiftMonth(thisMonth, 3);
  const months = monthsBetween(fromMonth, toMonth);
  const start = `${fromMonth}-01`;
  const end = addDays(`${toMonth}-${String(daysInMonth(toMonth)).padStart(2, "0")}`, 1);

  const [rows] = await db.query(
    `SELECT status, arrival, departure, nights, rig_length_ft, needs_sewer, rate_type, amount_cents,
            refund_cents, payment_method, email, user_id, created_at, checked_in_at
       FROM reservations
      WHERE status IN ('confirmed','cancelled') AND arrival < ? AND departure > ?`,
    [end, start],
  );

  const byMonth = Object.fromEntries(months.map((m) => [m, {
    month: m, siteNights: 0, capacity: config.park.totalSites * daysInMonth(m), revenueCents: 0, arrivals: 0, cancellations: 0,
  }]));

  const confirmed = rows.filter((r) => r.status === "confirmed");
  for (const r of rows) {
    const am = monthOf(r.arrival);
    if (r.status === "cancelled") {
      if (byMonth[am]) byMonth[am].cancellations += 1;
      continue;
    }
    if (byMonth[am]) byMonth[am].arrivals += 1;
    // Spread the stay's money evenly over its nights.
    const net = r.amount_cents - (r.refund_cents || 0);
    const perNight = net / r.nights;
    for (const night of eachNight(r.arrival, r.departure)) {
      const b = byMonth[monthOf(night)];
      if (!b) continue;
      b.siteNights += 1;
      b.revenueCents += perNight;
    }
  }
  const monthly = months.map((m) => {
    const b = byMonth[m];
    return { ...b, revenueCents: Math.round(b.revenueCents), occupancy: b.capacity ? b.siteNights / b.capacity : 0, future: m > thisMonth };
  });

  // Stays that arrive within the window.
  const inWindow = confirmed.filter((r) => r.arrival >= start && r.arrival < end);
  const cancelledInWindow = rows.filter((r) => r.status === "cancelled" && r.arrival >= start && r.arrival < end);
  const n = inWindow.length;
  const sum = (arr, f) => arr.reduce((a, r) => a + f(r), 0);

  const rigBuckets = [
    { label: "Under 30 ft", min: 0, max: 29 },
    { label: "30–39 ft", min: 30, max: 39 },
    { label: "40–49 ft", min: 40, max: 49 },
    { label: "50–59 ft", min: 50, max: 59 },
    { label: "60 ft +", min: 60, max: 999 },
  ].map((b) => ({ label: b.label, count: inWindow.filter((r) => r.rig_length_ft >= b.min && r.rig_length_ft <= b.max).length }));

  const rates = Object.keys(RATES).map((key) => ({
    key, label: RATES[key].label, count: inWindow.filter((r) => r.rate_type === key).length,
  }));

  const lengths = [
    { label: "1 night", test: (x) => x === 1 },
    { label: "2–3 nights", test: (x) => x >= 2 && x <= 3 },
    { label: "4–6 nights", test: (x) => x >= 4 && x <= 6 },
    { label: "1–4 weeks", test: (x) => x >= 7 && x <= 29 },
    { label: "Month +", test: (x) => x >= 30 },
  ].map((b) => ({ label: b.label, count: inWindow.filter((r) => b.test(r.nights)).length }));

  // Weekday of arrival (0 = Sunday).
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, i) => ({
    label, count: inWindow.filter((r) => new Date(`${r.arrival}T12:00:00Z`).getUTCDay() === i).length,
  }));

  const leadDays = inWindow.map((r) => {
    const booked = new Date(r.created_at).toISOString().slice(0, 10);
    return Math.max(0, Math.round((Date.parse(`${r.arrival}T00:00:00Z`) - Date.parse(`${booked}T00:00:00Z`)) / 86400000));
  }).sort((a, b) => a - b);

  const guests = new Map();
  for (const r of inWindow) guests.set(r.email, (guests.get(r.email) || 0) + 1);

  const pastCount = sum(monthly.filter((m) => !m.future), (m) => m.siteNights);
  const pastCap = sum(monthly.filter((m) => !m.future), (m) => m.capacity);

  return {
    fromMonth,
    toMonth,
    thisMonth,
    totalSites: config.park.totalSites,
    monthly,
    totals: {
      stays: n,
      siteNights: sum(monthly, (m) => m.siteNights),
      revenueCents: sum(monthly, (m) => m.revenueCents),
      occupancyToDate: pastCap ? pastCount / pastCap : 0,
      averageNights: n ? sum(inWindow, (r) => r.nights) / n : 0,
      averageStayCents: n ? Math.round(sum(inWindow, (r) => r.amount_cents - (r.refund_cents || 0)) / n) : 0,
      medianLeadDays: leadDays.length ? leadDays[Math.floor(leadDays.length / 2)] : 0,
      cancellations: cancelledInWindow.length,
      cancellationRate: n + cancelledInWindow.length ? cancelledInWindow.length / (n + cancelledInWindow.length) : 0,
      sewerShare: n ? inWindow.filter((r) => r.needs_sewer).length / n : 0,
      repeatGuests: [...guests.values()].filter((c) => c > 1).length,
      uniqueGuests: guests.size,
      dueAtCheckInCents: sum(confirmed.filter((r) => r.payment_method === "at_arrival" && !r.checked_in_at && r.departure > today), (r) => r.amount_cents),
    },
    rigBuckets,
    rates,
    lengths,
    weekdays,
  };
}

module.exports = { summary, monthsBetween, shiftMonth };
