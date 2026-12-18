// Front desk (admin) page: login, Today, Reservations, check-in, site numbers,
// new bookings. Guests/Staff tabs: admin-users.js. Stats tab: admin-stats.js.
(() => {
  const $ = (s, root = document) => root.querySelector(s);
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const shortDow = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" });
  const longDow = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const when = (iso) => (iso ? new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }) : "");
  const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const rateShort = { regular: "Regular", passport_america: "Passport Am.", coast_to_coast: "Coast to Coast" };

  const state = { me: null, status: null, tab: "today", rows: [] };
  const panels = {}; // tab name -> loader
  const drawer = $("#drawer");
  // The × always closes, even with required fields still empty.
  $("#drawer-close").addEventListener("click", () => drawer.close());
  // Enter in a field must not submit (and close) the panel.
  $("#drawer-form").addEventListener("submit", (e) => e.preventDefault());

  async function api(path, options = {}) {
    const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json" }, credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (data.needLogin) { showView("login"); throw new Error("login"); }
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function showView(name) {
    for (const v of ["login", "password", "admin"]) $(`#${v}-view`).hidden = v !== name;
    $("#logout").hidden = name === "login";
    if (name === "login") $("#whoami").textContent = "";
  }

  // ------------------------------------------------------------- start
  async function start() {
    const me = await api("/api/me");
    if (!me.loggedIn || me.role === "guest") return showView("login");
    state.me = me;
    $("#whoami").textContent = `${me.name} · ${me.role === "owner" ? "Owner" : "Staff"}`;
    if (me.mustChangePassword) return showPasswordForm(true);
    showView("admin");
    state.status = await api("/api/admin/status");
    const s = state.status;
    const notes = [];
    if (!s.stripe) notes.push("Online payments are off: new reservations are pay at check-in.");
    else if (s.testMode) notes.push("Stripe is in TEST mode: no real cards are charged.");
    if (!s.email) notes.push("Email is off (Resend key missing): guests won't get confirmations or login links.");
    if (!s.sms) notes.push("Texting is off (Twilio not set up).");
    $("#status-banner").hidden = !notes.length;
    $("#status-banner").textContent = notes.join(" ");
    document.querySelector('[data-tab="staff"]').hidden = me.role !== "owner";
    $("#change-pw").hidden = me.builtIn;
    if (!$("#today-date").value) $("#today-date").value = s.today;
    switchTab(state.tab);
  }

  // -------------------------------------------------------------- tabs
  function switchTab(name) {
    state.tab = name;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("is-active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => { p.hidden = p.dataset.panel !== name; });
    const load = panels[name];
    if (load) load().catch(showError);
  }
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const t = e.target.closest(".tab");
    if (t) switchTab(t.dataset.tab);
  });
  const refresh = () => { const load = panels[state.tab]; if (load) load().catch(showError); };
  function showError(err) { if (err.message !== "login") alert(err.message); }

  // ------------------------------------------------------------- Today
  function checkBox(r) {
    if (r.status !== "confirmed") return "";
    return `<label class="checkin" title="${r.checkedIn ? `Checked in ${esc(when(r.checkedInAt))} by ${esc(r.checkedInBy)}` : "Mark checked in"}">
      <input type="checkbox" data-checkin="${r.id}" ${r.checkedIn ? "checked" : ""}><span>${r.checkedIn ? "In" : "Check in"}</span></label>`;
  }

  function guestCard(r, { showCheckIn }) {
    const due = r.paymentMethod === "at_arrival" ? `<span class="pill pill--due">${money(r.amountCents)} due</span>` : `<span class="pill">Paid online</span>`;
    const member = r.rateType !== "regular" ? `<span class="pill pill--warn">Check ${esc(rateShort[r.rateType])} card</span>` : "";
    return `<div class="guest-row ${r.checkedIn ? "is-in" : ""}" data-id="${r.id}">
      ${showCheckIn ? checkBox(r) : ""}
      <button type="button" class="guest-row__main" data-open="${r.id}">
        <strong>${esc(r.firstName)} ${esc(r.lastName)}</strong>
        <span class="sub">${r.rigLengthFt} ft · ${r.needsSewer ? "needs sewer" : "no sewer"} · ${short(r.arrival)} → ${short(r.departure)} (${r.nights} night${r.nights === 1 ? "" : "s"}) · ${esc(r.phone)}</span>
      </button>
      <span class="guest-row__site">${r.siteNumber ? `Site <strong>${esc(r.siteNumber)}</strong>` : `<span class="pill pill--warn">No site yet</span>`}</span>
      <span class="guest-row__tags">${due}${member}</span>
    </div>`;
  }

  const list = (rows, opts, empty) => (rows.length ? rows.map((r) => guestCard(r, opts)).join("") : `<p class="muted">${empty}</p>`);

  panels.today = async () => {
    const day = $("#today-date").value || state.status.today;
    const t = await api(`/api/admin/today?date=${day}`);
    const all = [...t.arrivals, ...t.departures, ...t.staying];
    state.rows = all;
    $("#today-title").textContent = day === state.status.today ? `Today — ${longDow(day)}` : longDow(day);
    const waiting = t.arrivals.filter((r) => !r.checkedIn).length;
    const noSite = t.arrivals.filter((r) => !r.siteNumber).length;
    $("#today-summary").textContent = `${t.arrivals.length} arriving (${waiting} not checked in yet${noSite ? `, ${noSite} without a site` : ""}) · ${t.departures.length} leaving · ${t.sitesInUse} of ${t.totalSites} sites in use tonight`;
    $("#today-arrivals").innerHTML = list(t.arrivals, { showCheckIn: true }, "No arrivals.");
    $("#today-departures").innerHTML = list(t.departures, { showCheckIn: false }, "No departures.");
    $("#today-staying").innerHTML = list(t.staying, { showCheckIn: true }, "Nobody staying over.");
  };
  $("#today-date").addEventListener("change", refresh);
  $("#today-prev").addEventListener("click", () => { $("#today-date").value = addDays($("#today-date").value, -1); refresh(); });
  $("#today-next").addEventListener("click", () => { $("#today-date").value = addDays($("#today-date").value, 1); refresh(); });

  // Check-in boxes and "open" buttons anywhere on the page.
  document.addEventListener("change", async (e) => {
    const box = e.target.closest("input[data-checkin]");
    if (!box) return;
    box.disabled = true;
    try {
      await api(`/api/admin/reservations/${box.dataset.checkin}/checkin`, { method: "POST", body: JSON.stringify({ checkedIn: box.checked }) });
      refresh();
    } catch (err) { box.checked = !box.checked; box.disabled = false; showError(err); }
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-open]");
    if (b && !e.target.closest("label.checkin")) openDrawer(state.rows.find((r) => r.id === Number(b.dataset.open)));
  });

  // ------------------------------------------------------ Reservations
  panels.reservations = async () => { await Promise.all([loadOccupancy(), loadRows()]); };

  async function loadOccupancy() {
    const o = await api("/api/admin/occupancy?days=30");
    $("#occ-legend").textContent = `${o.totalSites} sites total · ${o.sewerSites} with sewer · click a day to see who's here`;
    const picked = $("#f-date").value;
    $("#occ").innerHTML = o.nights.map((n) => {
      const pct = Math.min(100, (n.total / o.totalSites) * 100);
      const cls = n.total >= o.totalSites ? "is-full" : pct >= 80 ? "is-high" : "";
      return `<button type="button" class="occ__col ${n.date === picked ? "is-picked" : ""}" data-date="${n.date}"
        title="${shortDow(n.date)}: ${n.total}/${o.totalSites} sites, ${n.sewer}/${o.sewerSites} sewer">
        <span class="occ__num">${n.total}</span>
        <span class="occ__bar"><span class="occ__fill ${cls}" data-pct="${pct}"></span></span>
        <span class="occ__day">${shortDow(n.date)}</span></button>`;
    }).join("");
    // Heights via CSSOM (inline style attributes are blocked by the CSP).
    document.querySelectorAll(".occ__fill").forEach((el) => { el.style.height = `${el.dataset.pct}%`; });
  }

  $("#occ").addEventListener("click", (e) => {
    const col = e.target.closest(".occ__col");
    if (!col) return;
    const f = $("#f-date");
    f.value = f.value === col.dataset.date ? "" : col.dataset.date;
    if (f.value) $("#f-status").value = "active";
    loadOccupancy();
    loadRows();
  });

  async function loadRows() {
    const p = new URLSearchParams({ status: $("#f-status").value });
    if ($("#f-date").value) p.set("date", $("#f-date").value);
    if ($("#f-q").value.trim()) p.set("q", $("#f-q").value.trim());
    const data = await api(`/api/admin/reservations?${p}`);
    state.rows = data.reservations;
    $("#rows").innerHTML = state.rows.length ? state.rows.map((r) => `
      <tr data-open="${r.id}">
        <td>${checkBox(r)}</td>
        <td>${esc(r.firstName)} ${esc(r.lastName)}<span class="sub">${esc(r.code)} · ${esc(r.phone)}</span></td>
        <td>${short(r.arrival)} → ${short(r.departure)}<span class="sub">${r.nights} night${r.nights === 1 ? "" : "s"}</span></td>
        <td>${r.rigLengthFt} ft</td>
        <td>${r.needsSewer ? "Yes" : "No"}</td>
        <td>${rateShort[r.rateType]}</td>
        <td>${money(r.amountCents)}${r.paymentMethod === "at_arrival" ? `<span class="sub">due at check-in</span>` : r.refundCents ? `<span class="sub">refunded ${money(r.refundCents)}</span>` : `<span class="sub">paid online</span>`}</td>
        <td>${r.siteNumber ? esc(r.siteNumber) : r.status === "confirmed" ? `<span class="pill pill--warn">none</span>` : "—"}</td>
        <td><span class="status status--${r.status}">${r.status}</span></td>
      </tr>`).join("") : `<tr><td class="empty" colspan="9">No reservations match.</td></tr>`;
    $("#count").textContent = state.rows.length ? `${state.rows.length} reservation${state.rows.length === 1 ? "" : "s"}` : "";
  }

  $("#f-status").addEventListener("change", loadRows);
  $("#f-date").addEventListener("change", () => { loadRows(); loadOccupancy(); });
  let t;
  $("#f-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadRows, 300); });

  // ----------------------------------------------------------- drawer
  function openDrawer(r) {
    if (!r) return;
    const details = [
      ["Status", r.status + (r.cancelledBy ? ` (by ${r.cancelledBy}, ${when(r.cancelledAt)})` : "")],
      ["Confirmation", r.code],
      ["Phone", r.phone], ["Email", r.email],
      ["Texts", r.smsOptIn ? "Yes, opted in" : "No"],
      ["Arrive", `${shortDow(r.arrival)} 3:00 p.m.`], ["Depart", `${shortDow(r.departure)} 11:00 a.m.`],
      ["Nights", r.nights], ["Rig length", `${r.rigLengthFt} ft`], ["Sewer", r.needsSewer ? "Yes" : "No"],
      ["Rate", rateShort[r.rateType] + (r.rateType !== "regular" ? " — check membership card" : "")],
      ...(r.paymentMethod === "at_arrival"
        ? [["Payment", `${money(r.amountCents)} due at check-in`]]
        : [["Paid online", money(r.amountCents)], ["Refunded", r.refundCents ? money(r.refundCents) : "—"]]),
      ["Checked in", r.checkedIn ? `${when(r.checkedInAt)} by ${r.checkedInBy}` : "Not yet"],
      ["Free cancel until", when(r.freeCancelUntil)], ["Booked", when(r.confirmedAt || r.createdAt)],
      ["Guest notes", r.guestNotes || "—"],
      ...(r.paymentMethod === "at_arrival" ? [] : [["Stripe payment", r.stripePaymentIntent || "—"]]),
    ];
    const cancelBox = r.status === "confirmed" && r.paymentMethod === "at_arrival" ? `
      <div class="cancel-box">
        <strong>Cancel this reservation</strong>
        <p class="muted">Pay at check-in: nothing was charged, so there's no refund to handle.</p>
        <input type="hidden" name="refund" value="none">
        <button type="button" class="btn btn--danger" id="d-cancel">Cancel reservation</button>
      </div>` : r.status === "confirmed" ? `
      <div class="cancel-box">
        <strong>Cancel this reservation</strong>
        <p class="muted">Policy refund right now: ${r.cancelRefundCents ? money(r.cancelRefundCents) : "none (inside 24 hours)"}.</p>
        <label class="radio"><input type="radio" name="refund" value="policy" checked> Follow the policy</label>
        <label class="radio"><input type="radio" name="refund" value="full"> Refund in full (${money(r.amountCents)})</label>
        <label class="radio"><input type="radio" name="refund" value="none"> No refund</label>
        <button type="button" class="btn btn--danger" id="d-cancel">Cancel reservation</button>
      </div>` : "";

    $("#drawer-body").innerHTML = `
      <h2>${esc(r.firstName)} ${esc(r.lastName)}</h2>
      ${r.status === "confirmed" ? `<div class="checkin-big">${checkBox(r)}</div>` : ""}
      <label>Site
        <select id="d-site" ${r.status === "confirmed" ? "" : "disabled"}><option value="${esc(r.siteNumber || "")}">${r.siteNumber ? `Site ${esc(r.siteNumber)}` : "No site yet"}</option></select>
      </label>
      <p class="muted" id="d-site-note"></p>
      ${r.smsOptIn ? `<p class="muted">The guest gets a text when you assign or change their site.</p>` : ""}
      <label>Private notes<textarea id="d-notes">${esc(r.adminNotes || "")}</textarea></label>
      <p class="form-error" id="d-error" hidden></p>
      <div class="actions"><button type="button" class="btn" id="d-save">Save</button></div>
      <dl class="details">${details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <h3>Messages sent</h3>
      <div id="d-messages" class="muted">Loading…</div>
      ${cancelBox}`;

    $("#d-save").addEventListener("click", async () => {
      try {
        await api(`/api/admin/reservations/${r.id}`, { method: "PATCH", body: JSON.stringify({ ...(r.status === "confirmed" ? { siteNumber: $("#d-site").value } : {}), adminNotes: $("#d-notes").value }) });
        drawer.close();
        refresh();
      } catch (err) { drawerError(err); }
    });
    $("#d-cancel")?.addEventListener("click", async (e) => {
      const refund = (drawer.querySelector('input[name="refund"]:checked') || drawer.querySelector('input[name="refund"]')).value;
      const label = r.paymentMethod === "at_arrival" ? "(nothing was charged)" : { policy: "following the policy", full: "with a FULL refund", none: "with NO refund" }[refund];
      if (!confirm(`Cancel ${r.code} for ${r.firstName} ${r.lastName} ${label}? The guest will be emailed.`)) return;
      e.target.disabled = true;
      try {
        await api(`/api/admin/reservations/${r.id}/cancel`, { method: "POST", body: JSON.stringify({ refund }) });
        drawer.close();
        refresh();
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });
    drawer.showModal();
    if (r.status === "confirmed") {
      api(`/api/admin/reservations/${r.id}/sites`).then((o) => {
        const free = o.sites.filter((x) => x.free);
        const busy = o.sites.filter((x) => !x.free);
        const opt = (x) => `<option value="${x.number}" ${String(x.number) === r.siteNumber ? "selected" : ""} ${x.free ? "" : "disabled"}>Site ${x.number}${x.sewer ? "" : " (no sewer)"}${x.free ? "" : ` — ${esc(x.reason)}`}</option>`;
        $("#d-site").innerHTML = `<option value="" ${r.siteNumber ? "" : "selected"}>No site yet</option>
          <optgroup label="Free ${short(r.arrival)}–${short(r.departure)}${o.needsSewer ? ", with sewer" : ""}">${free.map(opt).join("")}</optgroup>
          ${busy.length ? `<optgroup label="Not available">${busy.map(opt).join("")}</optgroup>` : ""}`;
        $("#d-site-note").textContent = `${free.length} site${free.length === 1 ? "" : "s"} free for all ${r.nights} night${r.nights === 1 ? "" : "s"}${o.needsSewer ? " (sewer sites only)" : ""}.`;
      }).catch(() => {});
    }
    api(`/api/admin/reservations/${r.id}/messages`).then(({ messages }) => {
      const label = { sent: "sent", failed: "FAILED", skipped: "not sent" };
      $("#d-messages").innerHTML = messages.length ? `<ul class="msg-list">${messages.map((m) => `<li>${esc(when(m.created_at))} · ${m.channel === "sms" ? "Text" : "Email"} · ${esc(m.kind.replace("_", " "))} · <strong>${label[m.status]}</strong>${m.status !== "sent" && m.detail ? ` (${esc(m.detail)})` : ""}</li>`).join("")}</ul>` : "None yet.";
    }).catch(() => { $("#d-messages").textContent = ""; });
  }

  function drawerError(err) {
    if (err.message === "login") return drawer.close();
    const box = $("#d-error");
    box.textContent = err.message;
    box.hidden = false;
  }

  // ------------------------------------------------------ new booking
  function openNewBooking(prefill = {}) {
    const today = state.status.today;
    $("#drawer-body").innerHTML = `
      <h2>New booking</h2>
      <p class="muted">For phone and walk-in guests. Always paid at check-in. If the email matches a guest account, the stay shows up in their account.</p>
      <div class="row-2">
        <label>Arrive<input type="date" id="n-arrival" min="${today}" value="${prefill.arrival || today}" required></label>
        <label>Depart<input type="date" id="n-departure" min="${addDays(today, 1)}" value="${prefill.departure || addDays(today, 1)}" required></label>
      </div>
      <div class="row-2">
        <label>Rig length (ft)<input type="number" id="n-rig" min="10" max="100" value="${esc(prefill.rigLengthFt || "")}" required></label>
        <label>Sewer
          <select id="n-sewer"><option value="">Choose…</option><option value="yes" ${prefill.needsSewer === true ? "selected" : ""}>Needs sewer</option><option value="no" ${prefill.needsSewer === false ? "selected" : ""}>No sewer</option></select>
        </label>
      </div>
      <label>Rate<select id="n-rate"><option value="regular">Regular</option><option value="passport_america">Passport America</option><option value="coast_to_coast">Coast to Coast</option></select></label>
      <div class="row-2">
        <label>First name<input type="text" id="n-first" maxlength="80" value="${esc(prefill.firstName || "")}" required></label>
        <label>Last name<input type="text" id="n-last" maxlength="80" value="${esc(prefill.lastName || "")}" required></label>
      </div>
      <div class="row-2">
        <label>Phone<input type="tel" id="n-phone" value="${esc(prefill.phone || "")}" required></label>
        <label>Email<input type="email" id="n-email" value="${esc(prefill.email || "")}" required></label>
      </div>
      <label class="check"><input type="checkbox" id="n-sms" ${prefill.smsOptIn ? "checked" : ""}> Guest agreed to get texts about this stay</label>
      <label>Notes from the guest<textarea id="n-notes" maxlength="500"></textarea></label>
      <p class="quote-line" id="n-quote"></p>
      <p class="form-error" id="d-error" hidden></p>
      <div class="actions"><button type="button" class="btn" id="n-save">Book it</button></div>`;
    const fields = ["n-arrival", "n-departure", "n-rig", "n-sewer", "n-rate"];
    const stay = () => ({
      arrival: $("#n-arrival").value, departure: $("#n-departure").value, rigLengthFt: Number($("#n-rig").value),
      needsSewer: $("#n-sewer").value === "" ? null : $("#n-sewer").value === "yes", rateType: $("#n-rate").value,
    });
    const updateQuote = async () => {
      const s = stay();
      if (!s.arrival || !s.departure || !s.rigLengthFt || s.needsSewer === null) { $("#n-quote").textContent = ""; return; }
      try {
        const q = await api("/api/quote", { method: "POST", body: JSON.stringify(s) });
        $("#n-quote").textContent = q.available
          ? `${q.nights} night${q.nights === 1 ? "" : "s"} · ${money(q.totalCents)} due at check-in · available`
          : `Full on ${q.fullNights.map(short).join(", ")}`;
      } catch (err) { $("#n-quote").textContent = err.message; }
    };
    fields.forEach((id) => $(`#${id}`).addEventListener("change", updateQuote));
    updateQuote();
    $("#n-save").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const r = await api("/api/admin/reservations", { method: "POST", body: JSON.stringify({
          ...stay(), firstName: $("#n-first").value, lastName: $("#n-last").value, phone: $("#n-phone").value,
          email: $("#n-email").value, notes: $("#n-notes").value, smsOptIn: $("#n-sms").checked,
        }) });
        state.rows = [r];
        openDrawer(r);
        refresh();
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });
    if (!drawer.open) drawer.showModal();
  }
  $("#new-booking").addEventListener("click", () => openNewBooking());

  // ------------------------------------------------------------ login
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    $("#login-error").hidden = true;
    try {
      await api("/api/staff/login", { method: "POST", body: JSON.stringify({ login: fd.get("login"), password: fd.get("password") }) });
      e.target.reset();
      await start();
    } catch (err) {
      $("#login-error").textContent = err.message;
      $("#login-error").hidden = false;
    }
  });
  $("#logout").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" }).catch(() => {});
    showView("login");
  });

  function showPasswordForm(firstTime) {
    showView("password");
    $("#pw-current-wrap").hidden = firstTime;
    $("#pw-cancel").hidden = firstTime;
    $("#pw-intro").textContent = firstTime
      ? "Welcome! Replace your temporary password with one only you know. At least 10 characters."
      : "At least 10 characters.";
  }
  $("#change-pw").addEventListener("click", () => showPasswordForm(false));
  $("#pw-cancel").addEventListener("click", () => start().catch(showError));
  $("#password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = $("#pw-error");
    err.hidden = true;
    if (fd.get("newPassword") !== fd.get("confirm")) { err.textContent = "The two new passwords don't match."; err.hidden = false; return; }
    try {
      await api("/api/me/password", { method: "POST", body: JSON.stringify({ currentPassword: fd.get("currentPassword"), newPassword: fd.get("newPassword") }) });
      e.target.reset();
      await start();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });

  // Shared with admin-users.js and admin-stats.js.
  window.Admin = { $, api, esc, money, short, when, panels, state, drawer, openDrawer, openNewBooking, drawerError, refresh, showError };
  document.addEventListener("DOMContentLoaded", () => start().catch(showError));
})();
