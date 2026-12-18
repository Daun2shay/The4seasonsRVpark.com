// Booking form: availability calendar, live price quote, and checkout.
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const money = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const addDays = (s, n) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };
  const longDate = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { data, status: res.status });
    return data;
  }

  // ------------------------------------------------------------- lightbox
  const lightbox = $("#lightbox");
  if (lightbox) {
    document.querySelectorAll(".gallery__item").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const img = $("img", lightbox);
        img.src = a.href;
        img.alt = $("img", a).alt;
        lightbox.showModal();
      });
    });
    lightbox.addEventListener("click", () => lightbox.close());
  }

  const form = $("#booking-form");
  if (!form) return;

  const els = {
    arrival: $("#arrival"), departure: $("#departure"), rig: $("#rig"), rate: $("#rate"),
    rateHint: $("#rate-hint"), quote: $("#quote"), guest: $("#step-guest"), error: $("#form-error"),
    pay: $("#pay-btn"), grid: $("#cal-grid"), title: $("#cal-title"),
    prev: $("#cal-prev"), next: $("#cal-next"),
  };

  let info = null;
  let nights = {}; // date -> { open, sewerOpen }
  let viewYear;
  let viewMonth;
  let lastQuote = null;
  let quoteSeq = 0;

  const sewerValue = () => {
    const v = form.querySelector('input[name="needsSewer"]:checked')?.value;
    return v === "yes" ? true : v === "no" ? false : null;
  };

  // ------------------------------------------------------------ calendar
  async function loadMonthData(y, m) {
    const from = ymd(y, m, 1);
    const to = ymd(m === 11 ? y + 1 : y, (m + 1) % 12, 1);
    const start = from < info.today ? info.today : from;
    if (to <= start) return;
    try {
      const data = await api(`/api/availability?from=${start}&to=${to}`);
      for (const n of data.nights) nights[n.date] = n;
    } catch {
      /* calendar is a convenience; the quote still checks availability */
    }
  }

  async function renderCalendar() {
    await loadMonthData(viewYear, viewMonth);
    const first = new Date(Date.UTC(viewYear, viewMonth, 1));
    const days = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    els.title.textContent = first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    const arrival = els.arrival.value;
    const departure = els.departure.value;
    const needSewer = sewerValue() === true;

    const frag = document.createDocumentFragment();
    for (const d of ["S", "M", "T", "W", "T", "F", "S"]) {
      const h = document.createElement("div");
      h.className = "cal__dow";
      h.textContent = d;
      frag.append(h);
    }
    for (let i = 0; i < first.getUTCDay(); i++) {
      const b = document.createElement("span");
      b.className = "cal__day is-blank";
      frag.append(b);
    }
    for (let d = 1; d <= days; d++) {
      const date = ymd(viewYear, viewMonth, d);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal__day";
      btn.textContent = d;
      btn.dataset.date = date;
      const n = nights[date];
      const outOfRange = date < info.today || date > info.maxDate;
      if (outOfRange) btn.disabled = true;
      else if (n && !n.open) btn.classList.add("is-full");
      else if (n && !n.sewerOpen) btn.classList.add("is-sewerfull");
      if (arrival && departure && date >= arrival && date < departure) btn.classList.add("is-sel");
      if (date === arrival || date === departure) btn.classList.add("is-edge");
      let label = longDate(date);
      if (n && !n.open) label += ", full";
      else if (n && !n.sewerOpen) label += needSewer ? ", no sewer sites left" : ", sewer sites full";
      btn.setAttribute("aria-label", label);
      frag.append(btn);
    }
    els.grid.replaceChildren(frag);

    const now = new Date(`${info.today}T12:00:00Z`);
    els.prev.disabled = viewYear < now.getUTCFullYear() || (viewYear === now.getUTCFullYear() && viewMonth <= now.getUTCMonth());
    const max = new Date(`${info.maxDate}T12:00:00Z`);
    els.next.disabled = viewYear > max.getUTCFullYear() || (viewYear === max.getUTCFullYear() && viewMonth >= max.getUTCMonth());
  }

  els.grid.addEventListener("click", (e) => {
    const btn = e.target.closest(".cal__day");
    if (!btn || btn.disabled || !btn.dataset.date) return;
    const date = btn.dataset.date;
    const a = els.arrival.value;
    if (!a || els.departure.value || date <= a) {
      els.arrival.value = date;
      els.departure.value = "";
    } else {
      els.departure.value = date;
    }
    syncDateLimits();
    renderCalendar();
    requestQuote();
  });

  els.prev.addEventListener("click", () => {
    viewMonth -= 1;
    if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
    renderCalendar();
  });
  els.next.addEventListener("click", () => {
    viewMonth += 1;
    if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
    renderCalendar();
  });

  function syncDateLimits() {
    els.arrival.min = info.today;
    els.arrival.max = info.maxDate;
    const a = els.arrival.value || info.today;
    els.departure.min = addDays(a, 1);
    els.departure.max = addDays(a, info.maxNights);
  }

  // --------------------------------------------------------------- quote
  function showQuote(html, bad = false) {
    els.quote.innerHTML = html;
    els.quote.classList.toggle("quote--bad", bad);
    els.quote.hidden = false;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  let quoteTimer;
  function requestQuote() {
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(runQuote, 250);
  }

  async function runQuote() {
    lastQuote = null;
    els.guest.disabled = true;
    const arrival = els.arrival.value;
    const departure = els.departure.value;
    const rig = Number(els.rig.value);
    const needsSewer = sewerValue();
    if (!arrival || !departure) {
      els.quote.hidden = true;
      return;
    }
    if (!rig || needsSewer === null) {
      showQuote(`<p>Enter your rig length and whether you need sewer to see your price.</p>`);
      return;
    }
    const seq = ++quoteSeq;
    showQuote(`<p><span class="spinner"></span>Checking availability…</p>`);
    try {
      const q = await api("/api/quote", {
        method: "POST",
        body: JSON.stringify({ arrival, departure, rigLengthFt: rig, needsSewer, rateType: els.rate.value }),
      });
      if (seq !== quoteSeq) return;
      if (!q.available) {
        const list = q.fullNights.slice(0, 6).map(longDate).join(", ") + (q.fullNights.length > 6 ? "…" : "");
        showQuote(`<div class="quote__total"><span>Not available</span></div>
          <p>${needsSewer ? "Our sewer sites are" : "We're"} full on: ${escapeHtml(list)}. Try other dates${needsSewer ? ", or call us" : ""} at (308) 962-4168.</p>`, true);
        return;
      }
      lastQuote = q;
      const cutoff = new Date(q.freeCancelUntil).toLocaleString("en-US", {
        timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      });
      document.querySelectorAll(".policy-cutoff").forEach((el) => { el.textContent = `${cutoff} Central (24 hours before check-in)`; });
      showQuote(`<div class="quote__total"><span>${q.breakdown && q.breakdown.includes("month") ? escapeHtml(q.breakdown) : `${q.nights} night${q.nights === 1 ? "" : "s"}`} · ${escapeHtml(q.rateLabel)}</span><strong>${money(q.totalCents)}</strong></div>
        <p>${longDate(q.arrival)} → ${longDate(q.departure)} · ${q.rigLengthFt} ft rig · ${q.needsSewer ? "sewer hookup" : "no sewer needed"} · tax included</p>
        <p>✓ Available — ${info.bookingMode === "pay" ? `free cancellation until ${escapeHtml(cutoff)}` : "pay at check-in, nothing charged now"}.</p>`);
      els.guest.disabled = !info.onlineBooking;
    } catch (err) {
      if (seq !== quoteSeq) return;
      showQuote(`<p>${escapeHtml(err.message)}</p>`, true);
    }
  }

  ["change", "input"].forEach((evt) => {
    els.arrival.addEventListener(evt, () => {
      if (els.departure.value && els.departure.value <= els.arrival.value) els.departure.value = "";
      syncDateLimits();
      jumpCalendarTo(els.arrival.value);
      requestQuote();
    });
    els.departure.addEventListener(evt, () => { renderCalendar(); requestQuote(); });
    els.rig.addEventListener(evt, requestQuote);
  });
  els.rate.addEventListener("change", () => {
    els.rateHint.hidden = els.rate.value === "regular";
    requestQuote();
  });
  form.querySelectorAll('input[name="needsSewer"]').forEach((r) => r.addEventListener("change", () => { renderCalendar(); requestQuote(); }));

  function jumpCalendarTo(date) {
    if (!date) return renderCalendar();
    const [y, m] = date.split("-").map(Number);
    viewYear = y;
    viewMonth = m - 1;
    renderCalendar();
  }

  // -------------------------------------------------------------- submit
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.error.hidden = true;
    if (!lastQuote) return;
    const fd = new FormData(form);
    const body = {
      arrival: lastQuote.arrival,
      departure: lastQuote.departure,
      rigLengthFt: lastQuote.rigLengthFt,
      needsSewer: lastQuote.needsSewer,
      rateType: lastQuote.rateType,
      firstName: fd.get("firstName"),
      lastName: fd.get("lastName"),
      phone: fd.get("phone"),
      email: fd.get("email"),
      notes: fd.get("notes"),
      agreePolicy: fd.get("agreePolicy") === "on",
      smsOptIn: fd.get("smsOptIn") === "on",
    };
    const missing = ["firstName", "lastName", "phone", "email"].filter((k) => !String(body[k] || "").trim());
    form.querySelectorAll("#step-guest input").forEach((i) => i.removeAttribute("aria-invalid"));
    missing.forEach((k) => form.elements[k].setAttribute("aria-invalid", "true"));
    if (missing.length) return showError("Please fill in your name, phone and email.");
    if (!body.agreePolicy) return showError("Please accept the cancellation policy to continue.");

    els.pay.disabled = true;
    els.pay.innerHTML = `<span class="spinner"></span> ${info.bookingMode === "pay" ? "Starting secure payment…" : "Reserving your site…"}`;
    try {
      const result = await api("/api/reservations", { method: "POST", body: JSON.stringify(body) });
      window.location.assign(result.checkoutUrl || result.reservationUrl);
    } catch (err) {
      showError(err.message);
      if (err.status === 409) { nights = {}; renderCalendar(); runQuote(); }
      els.pay.disabled = false;
      els.pay.textContent = submitLabel();
    }
  });

  function submitLabel() {
    return info.bookingMode === "pay" ? "Continue to secure payment" : "Reserve my site — pay at check-in";
  }

  function showError(msg) {
    els.error.textContent = msg;
    els.error.hidden = false;
  }

  // ---------------------------------------------------------------- init
  (async () => {
    try {
      info = await api("/api/info");
    } catch {
      $("#booking-offline").hidden = false;
      form.querySelector("#step-stay").disabled = true;
      return;
    }
    if (!info.onlineBooking) $("#booking-offline").hidden = false;
    document.querySelectorAll(info.bookingMode === "pay" ? ".mode-pay" : ".mode-request").forEach((el) => { el.hidden = false; });
    els.pay.textContent = submitLabel();
    els.rig.min = info.minRigLengthFt;
    els.rig.max = info.maxRigLengthFt;
    const [y, m] = info.today.split("-").map(Number);
    viewYear = y;
    viewMonth = m - 1;
    syncDateLimits();
    renderCalendar();
    prefillFromAccount();
  })();

  // Logged-in guests: fill in what we know (they can still change it).
  async function prefillFromAccount() {
    let me;
    try { me = await api("/api/me"); } catch { return; }
    if (!me.loggedIn || me.role !== "guest") return;
    const p = me.profile;
    const f = form.elements;
    const set = (name, v) => { if (v && !f[name].value) f[name].value = v; };
    set("firstName", p.firstName);
    set("lastName", p.lastName);
    set("phone", p.phone);
    f.email.value = p.email;
    f.email.readOnly = true;
    if (p.smsOptIn) f.smsOptIn.checked = true;
    if (p.rigLengthFt && !els.rig.value) els.rig.value = p.rigLengthFt;
    if (p.needsSewer !== null && !form.querySelector('input[name="needsSewer"]:checked')) {
      const radio = form.querySelector(`input[name="needsSewer"][value="${p.needsSewer ? "yes" : "no"}"]`);
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }
    els.rig.dispatchEvent(new Event("input", { bubbles: true }));
    const note = $("#signed-in");
    note.textContent = `Booking as ${p.firstName} ${p.lastName} (${p.email}). This stay will show up in your account.`;
    note.hidden = false;
    $("#nav-account").textContent = "My account";
  }
})();
