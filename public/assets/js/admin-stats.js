// Front desk: Stats tab. Simple HTML bar charts (no outside libraries), each
// with hover tooltips and a table view.
(() => {
  const { $, api, esc, money, panels } = window.Admin;
  const pct = (x) => `${Math.round(x * 100)}%`;
  const monthName = (m, long) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-US", { month: long ? "long" : "short", year: long ? "numeric" : undefined, timeZone: "UTC" });
  const monthTick = (m, i) => (i === 0 || m.endsWith("-01") ? `${monthName(m)} ’${m.slice(2, 4)}` : monthName(m));
  const dollars = (c) => `$${Math.round(c / 100).toLocaleString("en-US")}`;

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  // Vertical bar chart. items: [{ key, label, value, future, tip }]
  function barChart(el, items, { max, ticks, fmt, highlight }) {
    const grid = ticks.map((t) => `<div class="vbars__grid" data-bottom="${(t / max) * 100}"><span>${fmt(t)}</span></div>`).join("");
    el.innerHTML = `
      <div class="vbars">
        <div class="vbars__plot">${grid}
          ${items.map((it, i) => `
            <div class="vbars__col" data-i="${i}" tabindex="0" aria-label="${esc(it.tip.replace(/<[^>]+>/g, " "))}">
              <div class="vbars__bar ${it.future ? "is-future" : ""} ${it.key === highlight ? "is-now" : ""}" data-h="${Math.min(100, (it.value / max) * 100)}"></div>
            </div>`).join("")}
        </div>
        <div class="vbars__labels">${items.map((it) => `<span>${esc(it.label)}</span>`).join("")}</div>
      </div>
      <div class="chart-table" hidden></div>`;
    el.querySelectorAll(".vbars__grid").forEach((g) => { g.style.bottom = `${g.dataset.bottom}%`; });
    el.querySelectorAll(".vbars__bar").forEach((b) => { b.style.height = `${b.dataset.h}%`; });
    const tip = $("#tip");
    const show = (col) => {
      const it = items[Number(col.dataset.i)];
      tip.innerHTML = it.tip;
      tip.hidden = false;
      const r = col.getBoundingClientRect();
      const left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - tip.offsetWidth / 2));
      tip.style.left = `${left + window.scrollX}px`;
      tip.style.top = `${r.top + window.scrollY - tip.offsetHeight - 8}px`;
      col.classList.add("is-hover");
    };
    const hide = (col) => { tip.hidden = true; col.classList.remove("is-hover"); };
    el.querySelectorAll(".vbars__col").forEach((col) => {
      col.addEventListener("mouseenter", () => show(col));
      col.addEventListener("mouseleave", () => hide(col));
      col.addEventListener("focus", () => show(col));
      col.addEventListener("blur", () => hide(col));
    });
  }

  function table(el, head, rows) {
    el.querySelector(".chart-table").innerHTML = `<table class="table table--compact"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }

  // Horizontal bars for counts: label, bar, number + share.
  function hbars(el, items) {
    const total = items.reduce((a, b) => a + b.count, 0);
    const max = Math.max(1, ...items.map((i) => i.count));
    el.innerHTML = items.map((i) => `
      <div class="hbar">
        <span class="hbar__label">${esc(i.label)}</span>
        <span class="hbar__track"><span class="hbar__fill" data-w="${(i.count / max) * 100}"></span></span>
        <span class="hbar__num">${i.count}${total ? ` <small>${pct(i.count / total)}</small>` : ""}</span>
      </div>`).join("") + (total ? "" : `<p class="muted">No stays in this period yet.</p>`);
    el.querySelectorAll(".hbar__fill").forEach((f) => { f.style.width = `${f.dataset.w}%`; });
  }

  panels.stats = async () => {
    const s = await api("/api/admin/stats");
    const t = s.totals;
    $("#st-range").textContent = `${monthName(s.fromMonth, true)} – ${monthName(s.toMonth, true)} · confirmed stays only`;
    const kpis = [
      ["Occupancy so far", pct(t.occupancyToDate), "nights filled ÷ site-nights, past months"],
      ["Revenue", dollars(t.revenueCents), "after refunds, incl. future bookings"],
      ["Stays", t.stays.toLocaleString("en-US"), `${t.siteNights.toLocaleString("en-US")} site-nights`],
      ["Average stay", `${t.averageNights.toFixed(1)} nights`, `${money(t.averageStayCents)} per stay`],
      ["Booked ahead", `${t.medianLeadDays} days`, "median, booking to arrival"],
      ["Cancellations", pct(t.cancellationRate), `${t.cancellations} cancelled`],
      ["Need sewer", pct(t.sewerShare), "of stays"],
      ["Repeat guests", `${t.repeatGuests}`, `of ${t.uniqueGuests} guests stayed 2+ times`],
      ["Due at check-in", dollars(t.dueAtCheckInCents), "not checked in yet"],
    ];
    $("#st-kpis").innerHTML = kpis.map(([k, v, sub]) => `<div class="kpi"><span class="kpi__label">${esc(k)}</span><span class="kpi__value">${esc(v)}</span><span class="kpi__sub">${esc(sub)}</span></div>`).join("");

    const occItems = s.monthly.map((m, i) => ({
      key: m.month, label: monthTick(m.month, i), value: m.occupancy, future: m.future,
      tip: `<strong>${monthName(m.month, true)}</strong><br>${pct(m.occupancy)} full${m.future ? " (booked so far)" : ""}<br>${m.siteNights} of ${m.capacity} site-nights`,
    }));
    barChart($("#st-occ"), occItems, { max: 1, ticks: [0, 0.25, 0.5, 0.75, 1], fmt: pct, highlight: s.thisMonth });
    table($("#st-occ"), ["Month", "Occupancy", "Site-nights", "Capacity", "Arrivals", "Cancelled"],
      s.monthly.map((m) => [monthName(m.month, true) + (m.future ? " (so far)" : ""), pct(m.occupancy), m.siteNights, m.capacity, m.arrivals, m.cancellations]));

    const revMax = niceMax(Math.max(...s.monthly.map((m) => m.revenueCents)));
    const revItems = s.monthly.map((m, i) => ({
      key: m.month, label: monthTick(m.month, i), value: m.revenueCents, future: m.future,
      tip: `<strong>${monthName(m.month, true)}</strong><br>${money(m.revenueCents)}${m.future ? " (booked so far)" : ""}`,
    }));
    barChart($("#st-rev"), revItems, { max: revMax, ticks: [0, revMax / 4, revMax / 2, (3 * revMax) / 4, revMax], fmt: dollars, highlight: s.thisMonth });
    table($("#st-rev"), ["Month", "Revenue"], s.monthly.map((m) => [monthName(m.month, true) + (m.future ? " (so far)" : ""), money(m.revenueCents)]));

    hbars($("#st-rigs"), s.rigBuckets);
    hbars($("#st-lengths"), s.lengths);
    hbars($("#st-rates"), s.rates);
    hbars($("#st-weekdays"), s.weekdays);
  };

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-table-toggle]");
    if (!b) return;
    const box = document.getElementById(b.dataset.tableToggle);
    const tbl = box.querySelector(".chart-table");
    const showTable = tbl.hidden;
    tbl.hidden = !showTable;
    box.querySelector(".vbars").hidden = showTable;
    b.textContent = showTable ? "Show chart" : "Show table";
  });
})();
