// Calendar dates are plain "YYYY-MM-DD" strings (the park's local dates).
// Moments in time are JS Dates (UTC). The park is on Central time.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toUtcDay(s) {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDays(s, n) {
  return new Date(toUtcDay(s) + n * 86400000).toISOString().slice(0, 10);
}

function nightsBetween(arrival, departure) {
  return Math.round((toUtcDay(departure) - toUtcDay(arrival)) / 86400000);
}

// Every night of a stay: arrival, arrival+1, ..., departure-1.
function eachNight(arrival, departure) {
  const out = [];
  for (let d = arrival; d < departure; d = addDays(d, 1)) out.push(d);
  return out;
}

// Today's date at the park.
function todayIn(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

// Offset (ms) of timeZone from UTC at the given instant.
function tzOffsetMs(timeZone, instant) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(instant);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// The instant when it is `date` `time` ("HH:MM") in timeZone.
function zonedTime(date, time, timeZone) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let result = guess - tzOffsetMs(timeZone, new Date(guess));
  // Second pass settles daylight-saving changeovers.
  result = guess - tzOffsetMs(timeZone, new Date(result));
  return new Date(result);
}

module.exports = { isValidDate, addDays, nightsBetween, eachNight, todayIn, zonedTime };
