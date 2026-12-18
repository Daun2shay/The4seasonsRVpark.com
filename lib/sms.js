// Text messages through Twilio's REST API. Optional: without the Twilio
// settings, texts are skipped (and logged). Guests only get texts if they
// ticked "Text me" (carriers require that opt-in); Twilio handles STOP.
const config = require("./config");

function isConfigured() {
  const t = config.twilio;
  return Boolean(t.accountSid && t.authToken && (t.from || t.messagingServiceSid));
}

// "(308) 555-0100" -> "+13085550100"; "+44..." stays. Returns null if unusable.
function toE164(phone) {
  const s = String(phone || "").trim();
  const d = s.replace(/\D/g, "");
  if (s.startsWith("+") && d.length >= 11 && d.length <= 15) return `+${d}`;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === "1") return `+${d}`;
  return null;
}

async function send(to, body) {
  const t = config.twilio;
  const params = new URLSearchParams({ To: to, Body: body });
  if (t.messagingServiceSid) params.set("MessagingServiceSid", t.messagingServiceSid);
  else params.set("From", t.from);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio error ${res.status}`);
  return data.sid;
}

module.exports = { isConfigured, toE164, send };
