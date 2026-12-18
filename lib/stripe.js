// Stripe Checkout: the guest pays on Stripe's own page, so card details never
// touch this server. Test-mode keys (sk_test_...) on the demo site.
const Stripe = require("stripe");
const config = require("./config");

const client = config.stripe.secretKey ? new Stripe(config.stripe.secretKey) : null;

function isConfigured() {
  return Boolean(client && config.stripe.webhookSecret);
}

function createCheckout({ reservationId, code, token, email, amountCents, description }) {
  return client.checkout.sessions.create(
    {
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: email,
      client_reference_id: code,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: amountCents,
          product_data: { name: `${config.park.name} reservation ${code}`, description },
        },
      }],
      payment_intent_data: {
        description: `Reservation ${code}`,
        metadata: { reservation_id: String(reservationId), code },
      },
      metadata: { reservation_id: String(reservationId), code },
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${config.publicUrl}/reservation/${token}?paid=1`,
      cancel_url: `${config.publicUrl}/reservation/${token}?unpaid=1`,
    },
    { idempotencyKey: `checkout-${reservationId}` },
  );
}

function retrieveSession(id) {
  return client.checkout.sessions.retrieve(id);
}

function expireSession(id) {
  return client.checkout.sessions.expire(id);
}

function refund(paymentIntent, amountCents, reservationId) {
  return client.refunds.create(
    { payment_intent: paymentIntent, amount: amountCents, reason: "requested_by_customer" },
    { idempotencyKey: `refund-${reservationId}` },
  );
}

function verifyWebhook(rawBody, signature) {
  return client.webhooks.constructEvent(rawBody, signature, config.stripe.webhookSecret);
}

module.exports = { isConfigured, createCheckout, retrieveSession, expireSession, refund, verifyWebhook };
