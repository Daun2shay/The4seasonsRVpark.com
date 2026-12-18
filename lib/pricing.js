// Prices are in cents and already include tax.
//
// Regular rate, the way the park does monthly rent:
//  - A month is a calendar month: arrive on the 7th, leave on the 7th of the
//    next month = 1 month, whether that month has 28, 29, 30 or 31 days.
//    (Arriving on the 29th–31st: the month ends on the last day of a shorter
//    month, e.g. Jan 31 → Feb 28.)
//  - Days left over after the full months use the cheapest mix of weekly and
//    nightly rates, never more than another month: arrive the 7th, leave the
//    14th of the next month = 1 month + 1 week.
// Membership rates are a flat nightly price, never more than the regular
// price for the same stay.
const { nightsBetween } = require("./dates");

const RATES = {
  regular: { label: "Regular rate" },
  passport_america: { label: "Passport America", nightly: 2000 },
  coast_to_coast: { label: "Coast to Coast", nightly: 3200 },
};

const REGULAR = { nightly: 4000, weekly: 18000, monthly: 55000 };

// Same day-of-month, `months` later; clamped to the end of shorter months.
function addMonths(date, months) {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

// Cheapest mix of weeks and nights for a stretch shorter than a month,
// capped at one month's rent.
function partialPrice(nights) {
  if (nights <= 0) return 0;
  const weeks = Math.floor(nights / 7);
  const rest = nights % 7;
  const mix = weeks * REGULAR.weekly + Math.min(rest * REGULAR.nightly, rest ? REGULAR.weekly : 0);
  return Math.min(mix, REGULAR.monthly);
}

function regularBreakdown(arrival, departure) {
  let months = 0;
  while (addMonths(arrival, months + 1) <= departure) months += 1;
  const extraNights = nightsBetween(addMonths(arrival, months), departure);
  return { months, extraNights, totalCents: months * REGULAR.monthly + partialPrice(extraNights) };
}

function describe(b) {
  const parts = [];
  if (b.months) parts.push(`${b.months} month${b.months === 1 ? "" : "s"}`);
  if (b.extraNights) parts.push(`${b.extraNights} night${b.extraNights === 1 ? "" : "s"}`);
  return parts.join(" + ");
}

function quote(arrival, departure, rateType) {
  const rate = RATES[rateType];
  if (!rate) throw new Error("Unknown rate type");
  const regular = regularBreakdown(arrival, departure);
  const nights = nightsBetween(arrival, departure);
  if (rateType === "regular") {
    return { totalCents: regular.totalCents, label: rate.label, months: regular.months, extraNights: regular.extraNights, breakdown: describe(regular) };
  }
  return { totalCents: Math.min(regular.totalCents, rate.nightly * nights), label: rate.label, months: 0, extraNights: nights, breakdown: "" };
}

module.exports = { RATES, REGULAR, quote, addMonths, partialPrice, regularBreakdown };
