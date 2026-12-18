// Front desk: Sites tab. One calendar row per site, plus the guests who
// still need a site. Assigning is done in the reservation panel (admin.js),
// or by clicking an empty day on a site.
(() => {
  const { $, api, esc, short, panels, state, drawer, openDrawer, drawerError, refresh } = window.Admin;
  const DAYS = 14;
  const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const diff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
  const dayHead = (d) => {
    const x = new Date(`${d}T12:00:00Z`);
    return `<span>${x.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })}</span>${x.toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "UTC" })}`;
  };
  let data = null;

  panels.sites = async () => {
    if (!$("#sites-from").value) $("#sites-from").value = state.status.today;
    data = await api(`/api/admin/sites?from=${$("#sites-from").value}&days=${DAYS}`);
    state.rows = data.stays;
    render();
  };

  function render() {
    const { from, days, today, sites, stays } = data;
    const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
    const cal = $("#sitecal");
    cal.style.gridTemplateColumns = `64px repeat(${days}, minmax(46px, 1fr))`;

    const parts = [`<div class="sitecal__corner">Site</div>`];
    dates.forEach((d, i) => parts.push(`<div class="sitecal__head ${d === today ? "is-today" : ""}" data-r="1" data-c="${i + 2}">${dayHead(d)}</div>`));
    sites.forEach((s, row) => {
      parts.push(`<div class="sitecal__site ${s.sewer ? "" : "is-nosewer"}" data-r="${row + 2}" data-c="1"><strong>${s.number}</strong>${s.sewer ? "" : "<small>no sewer</small>"}</div>`);
      dates.forEach((d, i) => parts.push(`<button type="button" class="sitecal__cell ${s.sewer ? "" : "is-nosewer"} ${d === today ? "is-today" : ""}" data-r="${row + 2}" data-c="${i + 2}" data-site="${s.number}" data-date="${d}" aria-label="Site ${s.number}, ${d}: empty"></button>`));
    });
    for (const r of stays) {
      if (!r.siteNumber) continue;
      const row = sites.findIndex((s) => String(s.number) === r.siteNumber);
      if (row < 0) continue;
      const start = Math.max(0, diff(from, r.arrival));
      const end = Math.min(days, diff(from, r.departure));
      if (end <= start) continue;
      const cut = `${r.arrival < from ? " is-cut-left" : ""}${r.departure > addDays(from, days) ? " is-cut-right" : ""}`;
      parts.push(`<button type="button" class="sitecal__stay${r.checkedIn ? " is-in" : ""}${cut}" data-open="${r.id}"
        data-r="${row + 2}" data-c="${start + 2}" data-span="${end - start}"
        title="${esc(`${r.firstName} ${r.lastName} · ${short(r.arrival)} → ${short(r.departure)} · ${r.rigLengthFt} ft${r.needsSewer ? " · sewer" : ""}${r.checkedIn ? " · checked in" : ""}`)}">
        ${r.checkedIn ? "✓ " : ""}${esc(r.lastName)}<small>${r.rigLengthFt} ft</small></button>`);
    }
    cal.innerHTML = parts.join("");
    cal.querySelectorAll("[data-r]").forEach((el) => {
      el.style.gridRow = el.dataset.r;
      el.style.gridColumn = el.dataset.span ? `${el.dataset.c} / span ${el.dataset.span}` : el.dataset.c;
    });

    // Guests in this window who still need a site, soonest first.
    const waiting = stays.filter((r) => !r.siteNumber);
    $("#unassigned").innerHTML = waiting.length ? `
      <div class="unassigned">
        <strong>${waiting.length} guest${waiting.length === 1 ? "" : "s"} still need${waiting.length === 1 ? "s" : ""} a site:</strong>
        ${waiting.map((r) => `<button type="button" class="chip" data-open="${r.id}">${esc(r.firstName)} ${esc(r.lastName)} · ${short(r.arrival)}–${short(r.departure)} · ${r.rigLengthFt} ft${r.needsSewer ? " · sewer" : ""}</button>`).join("")}
      </div>` : `<p class="muted">Everyone in these two weeks has a site.</p>`;
  }

  // Clicking an empty day: offer the guests without a site who are here that night.
  $("#sitecal").addEventListener("click", (e) => {
    const cell = e.target.closest(".sitecal__cell");
    if (!cell) return;
    const site = cell.dataset.site;
    const date = cell.dataset.date;
    const noSewer = cell.classList.contains("is-nosewer");
    const here = data.stays.filter((r) => !r.siteNumber && r.arrival <= date && r.departure > date);
    $("#drawer-body").innerHTML = `
      <h2>Site ${esc(site)}</h2>
      <p class="muted">${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}${noSewer ? " · no sewer hookup" : ""}</p>
      ${here.length ? `<p>Guests that night without a site:</p><div class="pick-list">${here.map((r) => {
        const blocked = noSewer && r.needsSewer;
        return `<div class="pick"><div><strong>${esc(r.firstName)} ${esc(r.lastName)}</strong>
          <span class="sub">${short(r.arrival)} → ${short(r.departure)} · ${r.rigLengthFt} ft · ${r.needsSewer ? "needs sewer" : "no sewer needed"}</span></div>
          ${blocked ? `<span class="pill pill--warn">needs sewer</span>` : `<button type="button" class="btn btn--small" data-assign="${r.id}">Put on site ${esc(site)}</button>`}</div>`;
      }).join("")}</div>` : `<p class="muted">Every guest staying that night already has a site.</p>`}
      <p class="form-error" id="d-error" hidden></p>`;
    drawer.querySelectorAll("[data-assign]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await api(`/api/admin/reservations/${b.dataset.assign}`, { method: "PATCH", body: JSON.stringify({ siteNumber: site }) });
        drawer.close();
        refresh();
      } catch (err) { drawerError(err); b.disabled = false; }
    }));
    drawer.showModal();
  });

  const move = (n) => { $("#sites-from").value = addDays($("#sites-from").value || state.status.today, n); refresh(); };
  $("#sites-prev").addEventListener("click", () => move(-7));
  $("#sites-next").addEventListener("click", () => move(7));
  $("#sites-today").addEventListener("click", () => { $("#sites-from").value = state.status.today; refresh(); });
  $("#sites-from").addEventListener("change", refresh);

  // openDrawer is used by the stay bars and chips through [data-open].
  void openDrawer;
})();
