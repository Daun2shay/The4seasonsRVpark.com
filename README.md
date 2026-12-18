# The4seasonsRVpark.com

Website for The 4 Seasons RV Park in Elm Creek, Nebraska.

- `main` branch: the live static site (https://www.the4seasonsrvpark.com), deployed by `deploy.yml`.
- `demo` branch: the new design with online reservations, a Node.js app at
  https://demo.the4seasonsrvpark.com (password protected), deployed by `deploy-demo.yml`.

## Reservation app (demo branch)

Node.js 24 + Express + MySQL + Stripe Checkout + Resend email.

| Path | What |
|---|---|
| `server.js` | Web server and API |
| `lib/` | Reservations, pricing, availability, Stripe, email, admin login |
| `schema.sql` | Database tables (applied automatically at startup) |
| `public/` | Site pages, styles, scripts, photos |
| `public/admin.html` | Admin page at `/admin` |
| `test/` | Unit tests (`npm test`) |
| `scripts/integration-test.js` | Database test with a fake Stripe (cleans up after itself) |

### Rules

- 38 pull-thru sites; 35 have sewer. Guests who need sewer can only take the
  35; the system books instantly while there's room each night.
- Rigs 10–100 ft. Stays up to 180 nights, booked up to 365 days ahead.
- Prices include tax: $40/night, $180/week, $550/month. A month is date to
  date (the 7th to the 7th of the next month, however long that month is);
  days left over use the cheapest mix of weeks and nights, never more than
  another month.
  Passport America $20/night, Coast to Coast $32/night (never more than regular).
- Guests pay in full at booking (Stripe Checkout). Free cancellation until
  24 hours before 3 p.m. check-in on the arrival day, with an automatic full
  refund; after that, no refund. The admin can override.
- A site is held for 31 minutes while the guest is on the Stripe page.
- **Pay at check-in mode:** while the Stripe keys are empty, online payment
  is off. Reservations are booked right away with nothing charged; the guest
  pays at check-in and is asked to cancel at least 24 hours ahead. The
  admin page marks these "due at check-in". Adding both Stripe keys (and
  restarting) switches new bookings to pay-online; existing reservations
  keep the way they were booked.

### Staff, guests and texts

- Staff log in at `/admin` with their email and password. Owners add staff
  (who get a temporary password to change on first login) and guests (who get
  an email link; guests never have passwords). The `ADMIN_USERNAME` /
  `ADMIN_PASSWORD_HASH` login still works as a built-in owner. To make the
  first owner login on the server:
  `sudo systemd-run --quiet --wait --pipe -p User=fourseasons -p EnvironmentFile=/etc/fourseasons-demo.env -p WorkingDirectory=/srv/fourseasons-demo /usr/bin/node scripts/create-owner.js EMAIL FIRST LAST`
- Texts go through Twilio only to guests who tick "Text me": booking
  confirmation, a reminder from 10 a.m. the day before arrival, and the site
  number when staff assign one. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`
  and `TWILIO_FROM` (or `TWILIO_MESSAGING_SERVICE_SID`). Every email and text
  attempt is listed on the reservation in the admin page.

### Server

Runs as `fourseasons-demo.service` (user `fourseasons`, 127.0.0.1:3001) from
`/srv/fourseasons-demo`, behind Apache. Its own MySQL database
`fourseasons_demo` and user `fourseasons_demo`, separate from every other app.
Settings and secrets are in `/etc/fourseasons-demo.env` on the server (never in
git). After each deploy, the server runs `npm ci` and restarts the app.

Stripe webhook endpoint: `https://demo.the4seasonsrvpark.com/api/stripe/webhook`
with events `checkout.session.completed`, `checkout.session.expired`,
`checkout.session.async_payment_succeeded`.

Admin password hash: `npm run hash-password -- 'the-password'`, then put the
result in `ADMIN_PASSWORD_HASH`.

## Local development

```sh
npm install
cp .env.example .env   # fill in a local MySQL database
npm start              # http://localhost:3001
npm test
```
