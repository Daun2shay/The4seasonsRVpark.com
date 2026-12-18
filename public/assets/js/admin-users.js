// Front desk: Guests and Staff tabs (accounts are only made here).
(() => {
  const { $, api, esc, when, panels, drawer, drawerError, showError } = window.Admin;
  let guests = [];
  let staff = [];

  // Delete box at the bottom of a guest/staff panel.
  function deleteBox(u, what) {
    return `<div class="cancel-box">
      <strong>Delete this ${what}</strong>
      <p class="muted">${what === "guest"
        ? "Removes their account and login for good. Their reservations stay on the books, just no longer tied to an account."
        : "Removes their login for good. They're logged out right away. To lock them out for now instead, untick \"Login is on\"."}</p>
      <button type="button" class="btn btn--danger" id="u-delete">Delete ${esc(u.firstName)} ${esc(u.lastName)}</button>
    </div>`;
  }

  function wireDelete(u, reload) {
    $("#u-delete")?.addEventListener("click", async (e) => {
      if (!confirm(`Delete ${u.firstName} ${u.lastName} (${u.email}) for good? This can't be undone.`)) return;
      e.target.disabled = true;
      try {
        await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
        drawer.close();
        reload().catch(showError);
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });
  }

  // ----------------------------------------------------------- guests
  panels.guests = async () => {
    const q = $("#g-q").value.trim();
    const data = await api(`/api/admin/users?role=guest${q ? `&q=${encodeURIComponent(q)}` : ""}`);
    guests = data.users;
    $("#g-rows").innerHTML = guests.length ? guests.map((u) => `
      <tr data-guest="${u.id}" class="${u.active ? "" : "is-off"}">
        <td><strong>${esc(u.firstName)} ${esc(u.lastName)}</strong>${u.active ? "" : `<span class="sub">turned off</span>`}</td>
        <td>${esc(u.email)}</td>
        <td>${esc(u.phone || "—")}</td>
        <td>${u.rigLengthFt ? `${u.rigLengthFt} ft` : "—"}</td>
        <td>${u.smsOptIn ? "Yes" : "No"}</td>
        <td>${u.stays}</td>
        <td>${u.lastLoginAt ? esc(when(u.lastLoginAt)) : `<span class="sub">never</span>`}</td>
      </tr>`).join("") : `<tr><td class="empty" colspan="7">No guest accounts yet.</td></tr>`;
  };
  let t;
  $("#g-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => panels.guests().catch(showError), 300); });
  $("#g-rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-guest]");
    if (tr) openGuest(guests.find((u) => u.id === Number(tr.dataset.guest)));
  });
  $("#g-add").addEventListener("click", () => openGuest(null));

  function guestFields(u = {}) {
    return `
      <div class="row-2">
        <label>First name<input type="text" id="u-first" maxlength="80" value="${esc(u.firstName || "")}" required></label>
        <label>Last name<input type="text" id="u-last" maxlength="80" value="${esc(u.lastName || "")}" required></label>
      </div>
      <label>Email<input type="email" id="u-email" maxlength="254" value="${esc(u.email || "")}" required></label>
      <label>Phone<input type="tel" id="u-phone" value="${esc(u.phone || "")}"></label>
      <div class="row-2">
        <label>Rig length (ft)<input type="number" id="u-rig" min="10" max="100" value="${esc(u.rigLengthFt || "")}"></label>
        <label>Sewer
          <select id="u-sewer">
            <option value="">—</option>
            <option value="yes" ${u.needsSewer === true ? "selected" : ""}>Needs sewer</option>
            <option value="no" ${u.needsSewer === false ? "selected" : ""}>No sewer</option>
          </select>
        </label>
      </div>
      <label class="check"><input type="checkbox" id="u-sms" ${u.smsOptIn ? "checked" : ""}> Guest agreed to get texts (confirmations, reminders, site number)</label>`;
  }

  const guestBody = () => ({
    firstName: $("#u-first").value, lastName: $("#u-last").value, email: $("#u-email").value, phone: $("#u-phone").value,
    rigLengthFt: $("#u-rig").value ? Number($("#u-rig").value) : null,
    needsSewer: $("#u-sewer").value === "" ? null : $("#u-sewer").value === "yes", smsOptIn: $("#u-sms").checked,
  });

  function inviteResult(out) {
    const sent = out.emailSent
      ? "We emailed them a link to their account (good for 7 days)."
      : "Email is off, so nothing was sent. You can copy this link and text it to them (good for 7 days, works once):";
    return `<div class="notice"><p>${sent}</p>${out.emailSent ? "" : `<input type="text" readonly class="copy" value="${esc(out.inviteUrl)}">`}</div>`;
  }

  async function openGuest(u) {
    const isNew = !u;
    $("#drawer-body").innerHTML = `
      <h2>${isNew ? "Add a guest" : `${esc(u.firstName)} ${esc(u.lastName)}`}</h2>
      ${isNew ? `<p class="muted">They'll get an email with a link to their account. No password needed: they log in with a link sent to their email.</p>` : ""}
      ${guestFields(u || {})}
      ${isNew ? `<label class="check"><input type="checkbox" id="u-invite" checked> Email them a link to their account now</label>` : `
        <label class="check"><input type="checkbox" id="u-active" ${u.active ? "checked" : ""}> Account is on (they can log in)</label>`}
      <p class="form-error" id="d-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn" id="u-save">${isNew ? "Add guest" : "Save"}</button>
        ${isNew ? "" : `<button type="button" class="btn btn--outline" id="u-invite-btn">Send login link</button>
        <button type="button" class="btn btn--outline" id="u-book">Book a stay</button>`}
      </div>
      <div id="u-result"></div>
      ${isNew ? "" : `<h3>Stays</h3><div id="u-stays" class="muted">Loading…</div>${deleteBox(u, "guest")}`}`;
    if (!isNew) wireDelete(u, panels.guests);

    $("#u-save").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        if (isNew) {
          const out = await api("/api/admin/users", { method: "POST", body: JSON.stringify({ ...guestBody(), role: "guest", sendInvite: $("#u-invite").checked }) });
          $("#u-result").innerHTML = out.inviteUrl ? inviteResult(out) : `<div class="notice"><p>Guest added.</p></div>`;
          e.target.textContent = "Added";
        } else {
          await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ ...guestBody(), active: $("#u-active").checked }) });
          drawer.close();
        }
        panels.guests().catch(showError);
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });

    if (!isNew) {
      $("#u-invite-btn").addEventListener("click", async (e) => {
        e.target.disabled = true;
        try { $("#u-result").innerHTML = inviteResult(await api(`/api/admin/users/${u.id}/invite`, { method: "POST" })); } catch (err) { drawerError(err); }
        e.target.disabled = false;
      });
      $("#u-book").addEventListener("click", () => window.Admin.openNewBooking({
        firstName: u.firstName, lastName: u.lastName, email: u.email, phone: u.phone, rigLengthFt: u.rigLengthFt, needsSewer: u.needsSewer, smsOptIn: u.smsOptIn,
      }));
      api(`/api/admin/reservations?status=all&userId=${u.id}`).then(({ reservations }) => {
        window.Admin.state.rows = reservations;
        $("#u-stays").innerHTML = reservations.length ? `<ul class="msg-list">${reservations.map((r) =>
          `<li><button type="button" class="linkish" data-open="${r.id}">${esc(r.code)}</button> · ${esc(window.Admin.short(r.arrival))} → ${esc(window.Admin.short(r.departure))} · ${esc(r.status)}${r.siteNumber ? ` · site ${esc(r.siteNumber)}` : ""}</li>`).join("")}</ul>` : "No stays yet.";
      }).catch(() => {});
    }
    if (!drawer.open) drawer.showModal();
  }

  drawer.addEventListener("click", (e) => {
    if (e.target.matches("input.copy")) e.target.select();
  });

  // ------------------------------------------------------------ staff
  panels.staff = async () => {
    staff = (await api("/api/admin/users?role=staff")).users;
    $("#s-rows").innerHTML = staff.length ? staff.map((u) => `
      <tr data-staff="${u.id}" class="${u.active ? "" : "is-off"}">
        <td><strong>${esc(u.firstName)} ${esc(u.lastName)}</strong></td>
        <td>${esc(u.email)}</td>
        <td>${u.role === "owner" ? "Owner" : "Staff"}</td>
        <td>${!u.active ? "Turned off" : u.mustChangePassword ? "Hasn't logged in yet" : "Active"}</td>
        <td>${u.lastLoginAt ? esc(when(u.lastLoginAt)) : `<span class="sub">never</span>`}</td>
      </tr>`).join("") : `<tr><td class="empty" colspan="5">No staff logins yet. Add one for each person who works the front desk.</td></tr>`;
  };
  $("#s-rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-staff]");
    if (tr) openStaff(staff.find((u) => u.id === Number(tr.dataset.staff)));
  });
  $("#s-add").addEventListener("click", () => openStaff(null));

  const passwordNotice = (name, pw) => `<div class="notice"><p>Give ${esc(name)} this temporary password. They'll choose their own the first time they log in at <strong>/admin</strong>. It won't be shown again.</p>
    <input type="text" readonly class="copy mono" value="${esc(pw)}"></div>`;

  function openStaff(u) {
    const isNew = !u;
    const me = window.Admin.state.me;
    $("#drawer-body").innerHTML = `
      <h2>${isNew ? "Add staff" : `${esc(u.firstName)} ${esc(u.lastName)}`}</h2>
      <div class="row-2">
        <label>First name<input type="text" id="u-first" maxlength="80" value="${esc(u?.firstName || "")}" required></label>
        <label>Last name<input type="text" id="u-last" maxlength="80" value="${esc(u?.lastName || "")}" required></label>
      </div>
      <label>Email (used to log in)<input type="email" id="u-email" value="${esc(u?.email || "")}" required></label>
      <label>Phone<input type="tel" id="u-phone" value="${esc(u?.phone || "")}"></label>
      <label>Role
        <select id="u-role">
          <option value="staff" ${u?.role === "staff" ? "selected" : ""}>Staff: check-in, sites, bookings, guests</option>
          <option value="owner" ${u?.role === "owner" ? "selected" : ""}>Owner: everything, incl. staff logins</option>
        </select>
      </label>
      ${isNew ? "" : `<label class="check"><input type="checkbox" id="u-active" ${u.active ? "checked" : ""}> Login is on</label>`}
      <p class="form-error" id="d-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn" id="u-save">${isNew ? "Add and make password" : "Save"}</button>
        ${isNew ? "" : `<button type="button" class="btn btn--outline" id="u-reset">Reset password</button>`}
      </div>
      <div id="u-result"></div>
      ${!isNew && me.userId !== u.id ? deleteBox(u, "staff login") : ""}`;
    if (!isNew && me.userId === u.id) { $("#u-role").disabled = true; $("#u-active").disabled = true; }
    if (!isNew) wireDelete(u, panels.staff);

    const body = () => ({ firstName: $("#u-first").value, lastName: $("#u-last").value, email: $("#u-email").value, phone: $("#u-phone").value, role: $("#u-role").value });
    $("#u-save").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        if (isNew) {
          const out = await api("/api/admin/users", { method: "POST", body: JSON.stringify(body()) });
          $("#u-result").innerHTML = passwordNotice(out.user.firstName, out.temporaryPassword);
          e.target.textContent = "Added";
        } else {
          const b = body();
          if (me.userId === u.id) delete b.role;
          await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ ...b, ...(me.userId === u.id ? {} : { active: $("#u-active").checked }) }) });
          drawer.close();
        }
        panels.staff().catch(showError);
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });
    $("#u-reset")?.addEventListener("click", async (e) => {
      if (!confirm(`Make a new temporary password for ${u.firstName}? Their current password stops working and they're logged out.`)) return;
      e.target.disabled = true;
      try {
        const out = await api(`/api/admin/users/${u.id}/reset-password`, { method: "POST" });
        $("#u-result").innerHTML = passwordNotice(u.firstName, out.temporaryPassword);
        panels.staff().catch(showError);
      } catch (err) { drawerError(err); e.target.disabled = false; }
    });
    if (!drawer.open) drawer.showModal();
  }
})();
