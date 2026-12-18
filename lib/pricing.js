// Prices are in cents and already include tax.
// Regular stays use the cheapest mix of monthly (30 nights), weekly (7 nights)
// and nightly rates. Membership rates are a flat nightly price, never more
// than the regular price for the same stay.

const RATES = {
  regular: { label: "Regular rate" },
  passport_america: { label: "Passport America", nightly: 2000 },
  coast_to_coast: { label: "Coast to Coast", nightly: 3200 },
};

const REGULAR = { nightly: 4000, weekly: 18000, monthly: 55000 };

function regularPrice(nights) {
  const best = [0];
  for (let n = 1; n <= nights; n++) {
    best[n] = Math.min(
      best[n - 1] + REGULAR.nightly,
      best[Math.max(0, n - 7)] + REGULAR.weekly,
      best[Math.max(0, n - 30)] + REGULAR.monthly,
    );
  }
  return best[nights];
}

function quote(nights, rateType) {
  const rate = RATES[rateType];
  if (!rate) throw new Error("Unknown rate type");
  const regular = regularPrice(nights);
  if (rateType === "regular") return { totalCents: regular, label: rate.label };
  return { totalCents: Math.min(regular, rate.nightly * nights), label: rate.label };
}

module.exports = { RATES, REGULAR, quote, regularPrice };
