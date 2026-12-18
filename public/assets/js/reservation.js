// Guest's reservation page: /reservation/<token>
(() => {
  const box = document.getElementById("res");
  const token = location.pathname.split("/").pop();
  const params = new URLSearchParams(location.search);
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const longDate = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const when = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " Central";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let polls = 0;

  async function load() {
    const res = await fetch(`/api/reservations/${encodeURIComponent(token)}`);
    if (res.status === 404) {
      box.innerHTML = `<h1>Reservation not found</h1><p>Please check the link in your email, or call us at <a href="tel:+13089624168">(308) 962-4168</a>.</p>`;
      return;
    }
    let r = await res.json();
    // Back from Stripe without paying: release the held site right away.
    if (r.status === "pending" && params.has("unpaid")) {
      const c = await fetch(`/api/reservations/${encodeURIComponent(token)}/cancel`, { method: "POST" });
      if (c.ok) r = await c.json();
    }
    render(r);
    // Coming back from Stripe: the payment may take a few seconds to confirm.
    if (r.status === "pending" && params.has("paid") && polls < 15) {
      polls += 1;
      setTimeout(load, 2000);
    }
  }

  function render(r) {
    const atArrival = r.paymentMethod === "at_arrival";
    const titles = {
      confirmed: "You're all set!",
      pending: params.has("paid") ? "Confirming your payment…" : "Payment not finished",
      cancelled: "Reservation cancelled",
      expired: "Reservation not completed",
    };
    let intro = "";
    if (r.status === "confirmed") intro = atArrival
      ? `<p>Thanks, ${esc(r.firstName)}! Your site is reserved. Nothing has been charged — you'll pay <strong>${money(r.amountCents)}</strong> when you check in. Save this page (or your confirmation email to <strong>${esc(r.email)}</strong>) to view or cancel later. We'll assign your pull-thru site when you arrive.</p>`
      : `<p>Thanks, ${esc(r.firstName)}! Your stay is booked and paid. A confirmation was sent to <strong>${esc(r.email)}</strong>. We'll assign your pull-thru site when you arrive.</p>`;
    if (r.status === "pending" && params.has("paid")) intro = `<p><span class="spinner"></span>This usually takes just a few seconds.</p>`;
    if (r.status === "pending" && !params.has("paid")) intro = `<p>Your payment wasn't completed, so this reservation isn't booked yet. Your site is held for a few minutes — <a href="/#reserve">start again</a> to book.</p>`;
    if (r.status === "expired") intro = `<p>Payment wasn't completed, so nothing was booked and your card was not charged. <a href="/#reserve">Try again</a>.</p>`;
    if (r.status === "cancelled") intro = atArrival ? `<p>This reservation was cancelled. Nothing was charged.</p>` : `<p>This reservation was cancelled. ${r.refundCents ? `A refund of <strong>${money(r.refundCents)}</strong> was sent to your card; it usually shows up within 5–10 business days.` : "No refund was due under the cancellation policy."}</p>`;

    const rows = [
      ["Confirmation #", r.code],
      ["Name", `${r.firstName} ${r.lastName}`],
      ["Arrive", `${longDate(r.arrival)}, after 3:00 p.m.`],
      ["Depart", `${longDate(r.departure)}, by 11:00 a.m.`],
      ["Nights", r.nights],
      ["Rig length", `${r.rigLengthFt} ft`],
      ["Sewer hookup", r.needsSewer ? "Yes" : "No"],
      ["Rate", r.rateLabel + (r.rateType !== "regular" ? " (show your card at check-in)" : "")],
      [atArrival ? "Due at check-in" : r.status === "confirmed" || r.status === "cancelled" ? "Paid" : "Total", money(r.amountCents)],
    ];

    let cancelHtml = "";
    if (r.canCancel && atArrival) {
      cancelHtml = `<p>Plans changed? Please cancel by <strong>${when(r.freeCancelUntil)}</strong> (24 hours before check-in) so we can offer your site to another guest. Nothing will be charged.</p>
        <div class="actions"><button class="btn btn--danger" id="cancel-btn">Cancel reservation</button></div>`;
    } else if (r.canCancel) {
      cancelHtml = r.cancelRefundCents
        ? `<p>Free cancellation until <strong>${when(r.freeCancelUntil)}</strong>. If you cancel now you'll get a full refund of ${money(r.cancelRefundCents)}.</p>`
        : `<p>It's less than 24 hours before check-in, so cancelling now <strong>will not be refunded</strong>.</p>`;
      cancelHtml += `<div class="actions"><button class="btn btn--danger" id="cancel-btn">Cancel reservation</button></div>`;
    }

    box.innerHTML = `
      <span class="status status--${esc(r.status)}">${esc(r.status)}</span>
      <h1>${titles[r.status]}</h1>
      ${intro}
      <dl class="details">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      ${cancelHtml}
      <p class="note">Questions or changes? Call <a href="tel:+13089624168">(308) 962-4168</a>. 2005 US-183 Hwy, Elm Creek, NE — I-80 exit 257, north ½ mile.</p>`;

    document.getElementById("cancel-btn")?.addEventListener("click", async (e) => {
      const msg = atArrival
        ? "Cancel this reservation? Nothing will be charged."
        : r.cancelRefundCents
        ? `Cancel this reservation? You'll be refunded ${money(r.cancelRefundCents)}.`
        : "Cancel this reservation? It's within 24 hours of check-in, so you will NOT get a refund.";
      if (!confirm(msg)) return;
      e.target.disabled = true;
      const res = await fetch(`/api/reservations/${encodeURIComponent(token)}/cancel`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "Couldn't cancel. Please call us.");
        e.target.disabled = false;
        return;
      }
      params.delete("paid");
      render(data);
    });
  }

  load().catch(() => {
    box.innerHTML = `<h1>Something went wrong</h1><p>Please reload the page, or call us at (308) 962-4168.</p>`;
  });
})();
