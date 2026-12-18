// The park's 38 pull-thru sites and the rules for putting a guest on one:
//  - sites are numbered 1–38; 3, 4 and 5 have no sewer hookup
//  - a guest who needs sewer can't go on a no-sewer site
//  - two stays can't share a site on the same night (checkout day is free)
// No length limits: every site takes rigs up to 100 ft.
const config = require("./config");
const { BookingError } = require("./errors");

const NO_SEWER = new Set([3, 4, 5]);
const SITES = Array.from({ length: config.park.totalSites }, (_, i) => ({ number: i + 1, sewer: !NO_SEWER.has(i + 1) }));
const byNumber = new Map(SITES.map((s) => [String(s.number), s]));

function normalize(value) {
  if (value === null || value === undefined) return null;
  const v = String(value).trim().replace(/^#/, "").replace(/^0+(?=\d)/, "");
  return v === "" ? null : v;
}

// Site numbers taken by other confirmed stays on any night of [arrival, departure).
async function takenSites(db, { arrival, departure, excludeId = 0 }) {
  const [rows] = await db.query(
    `SELECT id, site_number, first_name, last_name, arrival, departure FROM reservations
      WHERE status = 'confirmed' AND site_number IS NOT NULL AND id <> ? AND arrival < ? AND departure > ?`,
    [excludeId, departure, arrival],
  );
  return new Map(rows.map((r) => [r.site_number, r]));
}

// Every site, marked free/unsuitable for this reservation.
async function optionsFor(db, r) {
  const taken = await takenSites(db, { arrival: r.arrival, departure: r.departure, excludeId: r.id });
  return SITES.map((s) => {
    const other = taken.get(String(s.number));
    let reason = null;
    if (other) reason = `${other.first_name} ${other.last_name} is there`;
    else if (r.needs_sewer && !s.sewer) reason = "no sewer";
    return { number: s.number, sewer: s.sewer, free: !reason, reason };
  });
}

// Throws a friendly error if the site can't be used for this reservation.
async function checkAssignment(db, r, site) {
  if (site === null) return;
  const s = byNumber.get(site);
  if (!s) throw new BookingError(`Sites are numbered 1 to ${SITES.length}.`);
  if (r.needs_sewer && !s.sewer) throw new BookingError(`Site ${site} has no sewer hookup, and this guest needs sewer.`);
  const taken = await takenSites(db, { arrival: r.arrival, departure: r.departure, excludeId: r.id });
  const other = taken.get(site);
  if (other) {
    throw new BookingError(`Site ${site} is taken by ${other.first_name} ${other.last_name} (${other.arrival} to ${other.departure}).`, 409);
  }
}

module.exports = { SITES, NO_SEWER, normalize, takenSites, optionsFor, checkAssignment };
