// Reservations admin page.
(() => {
  const $ = (s) => document.querySelector(s);
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const shortDow = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" });
  const when = (iso) => (iso ? new Date(iso.endsWith("Z") ? iso : `${iso}Z`).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }) : "");
  const rateShort = { regular: "Regular", passport_america: "Passport Am.", coast_to_coast: "Coast to Coast" };
  let rows = [];

  async function api(path, options = {}) {
    const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json" }, credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.endsWith("/login")) { showLogin(); throw new Error("login"); }
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function showLogin() {
    $("#login-view").hidden = false;
    $("#admin-view").hidden = true;
    $("#logout").hidden = true;
  }

  async function showAdmin() {
    $("#login-view").hidden = true;
    $("#admin-view").hidden = false;
    $("#logout").hidden = false;
    const s = await api("/api/admin/status");
    const notes = [];
    if (!s.stripe) notes.push("Online payments are off: new reservations are pay at check-in.");
    else if (s.testMode) notes.push("Stripe is in TEST mode: no real cards are charged.");
    if (!s.email) notes.push("Email is off (Resend key missing): guests won't get confirmation emails.");
    $("#status-banner").hidden = !notes.length;
    $("#status-banner").textContent = notes.join(" ");
    await Promise.all([loadOccupancy(), loadRows()]);
  }

  // ---------------------------------------------------------- occupancy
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

  // -------------------------------------------------------- reservations
  async function loadRows() {
    const p = new URLSearchParams({ status: $("#f-status").value });
    if ($("#f-date").value) p.set("date", $("#f-date").value);
    if ($("#f-q").value.trim()) p.set("q", $("#f-q").value.trim());
    const data = await api(`/api/admin/reservations?${p}`);
    rows = data.reservations;
    $("#rows").innerHTML = rows.length ? rows.map((r) => `
      <tr data-id="${r.id}">
        <td><strong>${esc(r.code)}</strong></td>
        <td>${esc(r.firstName)} ${esc(r.lastName)}<span class="sub">${esc(r.phone)}</span></td>
        <td>${short(r.arrival)} → ${short(r.departure)}<span class="sub">${r.nights} night${r.nights === 1 ? "" : "s"}</span></td>
        <td>${r.rigLengthFt} ft</td>
        <td>${r.needsSewer ? "Yes" : "No"}</td>
        <td>${rateShort[r.rateType]}</td>
        <td>${money(r.amountCents)}${r.paymentMethod === "at_arrival" ? `<span class="sub">due at check-in</span>` : r.refundCents ? `<span class="sub">refunded ${money(r.refundCents)}</span>` : `<span class="sub">paid online</span>`}</td>
        <td>${esc(r.siteNumber || "—")}</td>
        <td><span class="status status--${r.status}">${r.status}</span></td>
      </tr>`).join("") : `<tr><td class="empty" colspan="9">No reservations match.</td></tr>`;
    $("#count").textContent = rows.length ? `${rows.length} reservation${rows.length === 1 ? "" : "s"}` : "";
  }

  $("#rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr) openDrawer(rows.find((r) => r.id === Number(tr.dataset.id)));
  });
  $("#f-status").addEventListener("change", loadRows);
  $("#f-date").addEventListener("change", () => { loadRows(); loadOccupancy(); });
  let t;
  $("#f-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadRows, 300); });

  // -------------------------------------------------------------- drawer
  const drawer = $("#drawer");
  function openDrawer(r) {
    const details = [
      ["Status", r.status + (r.cancelledBy ? ` (by ${r.cancelledBy}, ${when(r.cancelledAt)})` : "")],
      ["Phone", r.phone], ["Email", r.email],
      ["Arrive", `${shortDow(r.arrival)} 3:00 p.m.`], ["Depart", `${shortDow(r.departure)} 11:00 a.m.`],
      ["Nights", r.nights], ["Rig length", `${r.rigLengthFt} ft`], ["Sewer", r.needsSewer ? "Yes" : "No"],
      ["Rate", rateShort[r.rateType] + (r.rateType !== "regular" ? " — check membership card" : "")],
      ...(r.paymentMethod === "at_arrival"
        ? [["Payment", `${money(r.amountCents)} due at check-in`]]
        : [["Paid online", money(r.amountCents)], ["Refunded", r.refundCents ? money(r.refundCents) : "—"]]),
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
      <p class="muted">${esc(r.code)}</p>
      <dl class="details">${details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <label>Site number<input type="text" id="d-site" maxlength="10" value="${esc(r.siteNumber || "")}"></label>
      <label>Private notes<textarea id="d-notes">${esc(r.adminNotes || "")}</textarea></label>
      <p class="form-error" id="d-error" hidden></p>
      <div class="actions"><button type="button" class="btn" id="d-save">Save</button></div>
      ${cancelBox}`;

    $("#d-save").addEventListener("click", async () => {
      try {
        await api(`/api/admin/reservations/${r.id}`, { method: "PATCH", body: JSON.stringify({ siteNumber: $("#d-site").value, adminNotes: $("#d-notes").value }) });
        drawer.close();
        loadRows();
      } catch (err) { showDrawerError(err); }
    });
    $("#d-cancel")?.addEventListener("click", async (e) => {
      const refund = (drawer.querySelector('input[name="refund"]:checked') || drawer.querySelector('input[name="refund"]')).value;
      const label = r.paymentMethod === "at_arrival" ? "(nothing was charged)" : { policy: "following the policy", full: "with a FULL refund", none: "with NO refund" }[refund];
      if (!confirm(`Cancel ${r.code} for ${r.firstName} ${r.lastName} ${label}? The guest will be emailed.`)) return;
      e.target.disabled = true;
      try {
        await api(`/api/admin/reservations/${r.id}/cancel`, { method: "POST", body: JSON.stringify({ refund }) });
        drawer.close();
        loadRows();
        loadOccupancy();
      } catch (err) { showDrawerError(err); e.target.disabled = false; }
    });
    drawer.showModal();
  }

  function showDrawerError(err) {
    if (err.message === "login") return drawer.close();
    $("#d-error").textContent = err.message;
    $("#d-error").hidden = false;
  }

  // --------------------------------------------------------------- login
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    $("#login-error").hidden = true;
    try {
      await api("/api/admin/login", { method: "POST", body: JSON.stringify({ username: fd.get("username"), password: fd.get("password") }) });
      e.target.reset();
      showAdmin();
    } catch (err) {
      $("#login-error").textContent = err.message;
      $("#login-error").hidden = false;
    }
  });
  $("#logout").addEventListener("click", async () => {
    await api("/api/admin/logout", { method: "POST" }).catch(() => {});
    showLogin();
  });

  showAdmin().catch((err) => { if (err.message !== "login") alert(err.message); });
})();
