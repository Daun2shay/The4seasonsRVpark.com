// An error whose message is safe to show to the person using the site.
class BookingError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

module.exports = { BookingError };
