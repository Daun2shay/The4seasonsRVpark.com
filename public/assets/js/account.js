// Guest account page: email-link login, upcoming/past stays, profile.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const day = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

  async function api(path, options = {}) {
    const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json" }, credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || "Something went wrong."); e.status = res.status; e.needLogin = !!data.needLogin; throw e; }
    return data;
  }

  function stayItem(s) {
    const status = s.status === "cancelled" ? `<span class="status status--cancelled">Cancelled</span>` : "";
    const pay = s.paymentMethod === "at_arrival" ? `${money(s.amountCents)} due at check-in` : `${money(s.amountCents)} paid`;
    const site = s.siteNumber ? ` · Site ${esc(s.siteNumber)}` : "";
    return `<li>
      <div><strong>${day(s.arrival)} → ${day(s.departure)}</strong>
        <span class="sub">${s.nights} night${s.nights === 1 ? "" : "s"} · ${s.rigLengthFt} ft · ${esc(s.rateLabel)} · ${pay}${site} · ${esc(s.code)}</span></div>
      <div>${status} <a class="btn btn--small btn--outline" href="${esc(s.manageUrl)}">${s.canCancel ? "View or cancel" : "View"}</a></div>
    </li>`;
  }

  function fillProfile(p) {
    const f = $("#profile-form").elements;
    f.firstName.value = p.firstName;
    f.lastName.value = p.lastName;
    f.phone.value = p.phone || "";
    f.email.value = p.email;
    f.rigLengthFt.value = p.rigLengthFt || "";
    f.needsSewer.value = p.needsSewer === null ? "" : p.needsSewer ? "yes" : "no";
    f.smsOptIn.checked = p.smsOptIn;
    $("#hello").textContent = `Hi, ${p.firstName}`;
  }

  async function showAccount() {
    const a = await api("/api/account");
    fillProfile(a.profile);
    $("#upcoming").innerHTML = a.upcoming.length ? a.upcoming.map(stayItem).join("") : `<li class="muted-text">No upcoming stays. <a href="/#reserve">Book one</a>.</li>`;
    $("#past").innerHTML = a.past.length ? a.past.map(stayItem).join("") : `<li class="muted-text">Nothing here yet.</li>`;
    $("#loading").hidden = true;
    $("#login-view").hidden = true;
    $("#account-view").hidden = false;
    $("#logout").hidden = false;
  }

  function showLogin() {
    $("#loading").hidden = true;
    $("#account-view").hidden = true;
    $("#login-view").hidden = false;
    $("#logout").hidden = true;
    if (new URLSearchParams(location.search).get("link") === "expired") $("#link-expired").hidden = false;
  }

  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    const email = e.target.elements.email.value.trim();
    $("#login-error").hidden = true;
    btn.disabled = true;
    try {
      const r = await api("/api/account/login-link", { method: "POST", body: JSON.stringify({ email }) });
      $("#sent").textContent = r.emailOn
        ? `If ${email} has an account, a login link is on its way. It works once and expires in 30 minutes. Check your spam folder if you don't see it.`
        : "Email isn't working on our end right now. Please call us at (308) 962-4168.";
      $("#sent").hidden = false;
    } catch (err) {
      $("#login-error").textContent = err.status === 429 ? "Too many tries. Please wait a few minutes." : err.message;
      $("#login-error").hidden = false;
    }
    btn.disabled = false;
  });

  $("#profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    $("#profile-error").hidden = true;
    $("#saved").hidden = true;
    try {
      const r = await api("/api/account", { method: "PATCH", body: JSON.stringify({
        firstName: f.firstName.value, lastName: f.lastName.value, phone: f.phone.value,
        rigLengthFt: f.rigLengthFt.value ? Number(f.rigLengthFt.value) : null,
        needsSewer: f.needsSewer.value === "" ? null : f.needsSewer.value === "yes",
        smsOptIn: f.smsOptIn.checked,
      }) });
      fillProfile(r.profile);
      $("#saved").hidden = false;
    } catch (err) {
      if (err.needLogin) return showLogin();
      $("#profile-error").textContent = err.message;
      $("#profile-error").hidden = false;
    }
  });

  $("#logout").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" }).catch(() => {});
    showLogin();
  });

  (async () => {
    try {
      const me = await api("/api/me");
      if (me.loggedIn && me.role === "guest") return await showAccount();
    } catch { /* fall through */ }
    showLogin();
  })();
})();
