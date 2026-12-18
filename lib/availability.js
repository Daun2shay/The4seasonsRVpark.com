// Site counts per night. A reservation takes up a site if it is confirmed, or
// pending and still inside its payment hold. 35 of the 38 sites have sewer:
// guests who need sewer can only use those; everyone else can use any site.
const config = require("./config");
const { eachNight } = require("./dates");

const ACTIVE = `(status = 'confirmed' OR (status = 'pending' AND hold_expires_at > UTC_TIMESTAMP()))`;

// Returns { "YYYY-MM-DD": { total, sewer } } of sites booked, for each night in [from, to).
async function bookedCounts(db, from, to, { excludeId = null } = {}) {
  const [rows] = await db.query(
    `SELECT id, arrival, departure, needs_sewer FROM reservations
     WHERE ${ACTIVE} AND arrival < ? AND departure > ? ${excludeId ? "AND id <> ?" : ""}`,
    excludeId ? [to, from, excludeId] : [to, from],
  );
  const counts = {};
  for (const night of eachNight(from, to)) counts[night] = { total: 0, sewer: 0 };
  for (const r of rows) {
    for (const night of eachNight(r.arrival, r.departure)) {
      if (!counts[night]) continue;
      counts[night].total += 1;
      if (r.needs_sewer) counts[night].sewer += 1;
    }
  }
  return counts;
}

function nightOpen(count, needsSewer) {
  const { totalSites, sewerSites } = config.park;
  if (count.total >= totalSites) return false;
  if (needsSewer && count.sewer >= sewerSites) return false;
  return true;
}

// Nights in the stay that are full for this guest (empty array = bookable).
async function fullNights(db, arrival, departure, needsSewer) {
  const counts = await bookedCounts(db, arrival, departure);
  return Object.entries(counts).filter(([, c]) => !nightOpen(c, needsSewer)).map(([n]) => n);
}

// For the calendar: nights in [from, to) and whether each is open.
async function calendar(db, from, to) {
  const counts = await bookedCounts(db, from, to);
  return Object.entries(counts).map(([date, c]) => ({
    date,
    open: nightOpen(c, false),
    sewerOpen: nightOpen(c, true),
  }));
}

module.exports = { bookedCounts, fullNights, calendar, ACTIVE };
