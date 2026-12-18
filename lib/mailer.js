// Email through Resend. Optional: without RESEND_API_KEY, bookings still work
// and emails are skipped (logged instead).
const { Resend } = require("resend");
const config = require("./config");

const resend = config.mail.resendApiKey ? new Resend(config.mail.resendApiKey) : null;
const park = config.park;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const when = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: park.timeZone, dateStyle: "medium", timeStyle: "short" }) + " Central";

async function send({ to, subject, html, text }) {
  if (!resend) {
    console.warn(`Email not sent (RESEND_API_KEY not set): "${subject}" to ${to}`);
    return;
  }
  const { error } = await resend.emails.send({
    from: config.mail.from,
    to,
    subject,
    html,
    text,
    ...(config.mail.replyTo ? { replyTo: config.mail.replyTo } : {}),
  });
  if (error) throw new Error(error.message || "Resend error");
}

function detailsRows(r) {
  return [
    ["Confirmation", r.code],
    ["Guest", `${r.firstName} ${r.lastName}`],
    ["Phone", r.phone],
    ["Email", r.email],
    ["Arrive", `${longDate(r.arrival)} (check-in 3:00 p.m.)`],
    ["Depart", `${longDate(r.departure)} (check-out 11:00 a.m.)`],
    ["Nights", r.nights],
    ["Rig length", `${r.rigLengthFt} ft`],
    ["Sewer hookup", r.needsSewer ? "Yes" : "No"],
    ["Rate", r.rateLabel],
    r.paymentMethod === "at_arrival" ? ["Due at check-in", money(r.amountCents)] : ["Paid", money(r.amountCents)],
  ];
}

function layout(title, intro, rows, after = "") {
  const table = rows.map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#5b6b5e">${esc(k)}</td><td style="padding:6px 0"><strong>${esc(v)}</strong></td></tr>`).join("");
  return `<div style="font-family:Segoe UI,Roboto,Arial,sans-serif;max-width:560px;margin:auto;color:#1f2a22">
  <h2 style="color:#2f5d3a">${esc(title)}</h2>
  <p>${intro}</p>
  <table style="border-collapse:collapse;font-size:15px">${table}</table>
  ${after}
  <p style="color:#5b6b5e;font-size:13px;margin-top:28px">${esc(park.name)} · 2005 US-183 Hwy, Elm Creek, NE 68836 · ${esc(park.phone)}<br>I-80 exit 257, then north ½ mile.</p>
</div>`;
}

function textVersion(title, rows, extra = "") {
  return `${title}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${extra}\n${park.name} · ${park.phone}`;
}

async function sendConfirmation(r, manageUrl) {
  const rows = detailsRows(r);
  const policy = r.paymentMethod === "at_arrival"
    ? `Nothing has been charged: you'll pay ${money(r.amountCents)} when you check in. If your plans change, please cancel by ${when(r.freeCancelUntil)} (24 hours before check-in) so we can offer your site to someone else.`
    : `Free cancellation until ${when(r.freeCancelUntil)} (24 hours before check-in). After that, the full stay is non-refundable.`;
  const html = layout(
    "Your reservation is confirmed",
    `Hi ${esc(r.firstName)}, thanks for booking with us! We'll assign your pull-thru site when you arrive.`,
    rows,
    `<p style="margin-top:20px">${esc(policy)}</p>
     <p><a href="${esc(manageUrl)}" style="display:inline-block;background:#2f5d3a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">View or cancel your reservation</a></p>`,
  );
  const text = textVersion("Your reservation is confirmed", rows, `${policy}\nView or cancel: ${manageUrl}\n`);
  await send({ to: r.email, subject: `Reservation confirmed: ${longDate(r.arrival)} (${r.code})`, html, text });
  if (config.mail.ownerEmail) {
    await send({
      to: config.mail.ownerEmail,
      subject: `New reservation ${r.code}: ${r.firstName} ${r.lastName}, ${r.arrival}`,
      html: layout("New reservation", r.paymentMethod === "at_arrival" ? "A new online reservation was made (pay at check-in)." : "A new online reservation was paid.", rows),
      text: textVersion("New reservation", rows),
    });
  }
}

async function sendCancellation(r) {
  const atArrival = r.paymentMethod === "at_arrival";
  const rows = atArrival ? detailsRows(r).filter(([k]) => k !== "Due at check-in") : [...detailsRows(r), ["Refund", r.refundCents ? money(r.refundCents) : "None"]];
  const note = atArrival
    ? "Nothing was charged, so there's nothing to refund. We hope to see you another time!"
    : r.refundCents
    ? `Your refund of ${money(r.refundCents)} has been sent to your card. It usually shows up within 5–10 business days.`
    : "This cancellation was made less than 24 hours before check-in, so the stay is non-refundable.";
  await send({
    to: r.email,
    subject: `Reservation cancelled (${r.code})`,
    html: layout("Your reservation was cancelled", `Hi ${esc(r.firstName)}, your reservation has been cancelled.`, rows, `<p>${esc(note)}</p>`),
    text: textVersion("Your reservation was cancelled", rows, note),
  });
  if (config.mail.ownerEmail) {
    await send({
      to: config.mail.ownerEmail,
      subject: `Cancelled ${r.code}: ${r.firstName} ${r.lastName}, ${r.arrival}`,
      html: layout("Reservation cancelled", "An online reservation was cancelled.", rows),
      text: textVersion("Reservation cancelled", rows),
    });
  }
}

// One-time login link for a guest. purpose: "login" (they asked) or "invite"
// (the park made their account).
async function sendLoginLink(user, url, purpose) {
  const invite = purpose === "invite";
  const title = invite ? `Your ${park.name} account` : "Your login link";
  const intro = invite
    ? `Hi ${esc(user.first_name)}, we've set up an account for you at ${esc(park.name)}. You can see your stays, change or cancel them, and book faster next time.`
    : `Hi ${esc(user.first_name)}, here's your link to log in to ${esc(park.name)}.`;
  const valid = invite ? "This link works once and expires in 7 days." : "This link works once and expires in 30 minutes.";
  const button = `<p style="margin:24px 0"><a href="${esc(url)}" style="background:#2f5d3a;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600">${invite ? "Open my account" : "Log in"}</a></p>
  <p style="color:#5b6b5e;font-size:13px">${valid} If you didn't expect this email, you can ignore it.</p>`;
  await send({
    to: user.email,
    subject: title,
    html: layout(title, intro, [], button),
    text: `${title}\n\n${invite ? "We've set up an account for you." : "Here's your login link."}\n${url}\n\n${valid}\n${park.name} · ${park.phone}`,
  });
}

// Someone asked for a guest login link with a staff/owner email.
async function sendStaffHint(user, adminUrl) {
  const title = "Log in at the front desk page";
  const intro = `Hi ${esc(user.first_name)}, someone (probably you) asked for a guest login link for this email. This is a staff account, so it logs in with your password on the front desk page instead.`;
  const button = `<p style="margin:24px 0"><a href="${esc(adminUrl)}" style="background:#2f5d3a;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600">Open the front desk</a></p>
  <p style="color:#5b6b5e;font-size:13px">Forgot your password? Ask an owner to reset it on the Staff tab. If you didn't ask for this, you can ignore it.</p>`;
  await send({
    to: user.email,
    subject: title,
    html: layout(title, intro, [], button),
    text: `${title}\n\nThis is a staff account: log in with your password at ${adminUrl}\n\n${park.name} · ${park.phone}`,
  });
}

module.exports = { sendConfirmation, sendCancellation, sendLoginLink, sendStaffHint, isConfigured: () => Boolean(resend) };
