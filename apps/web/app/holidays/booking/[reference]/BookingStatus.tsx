"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { accessTokenKey, formatDate, formatMoney, holidayApi, titleCase, type Booking, type CancellationTier } from "../../lib";

interface Response { booking: Booking; package: { slug: string; heroImage: string | null; inclusions: string[]; cancellationPolicy: CancellationTier[] } | null }

const STATUS: Record<Booking["status"], { label: string; tone: string; text: string }> = {
  HELD: { label: "Awaiting payment", tone: "amber", text: "Your seats are held. Complete payment to confirm the booking." },
  CONFIRMED: { label: "Confirmed", tone: "green", text: "Your holiday is booked. We'll send hotel vouchers and the final itinerary before you travel." },
  COMPLETED: { label: "Completed", tone: "green", text: "We hope you had a wonderful trip!" },
  CANCELLED: { label: "Cancelled", tone: "grey", text: "This booking has been cancelled." },
  EXPIRED: { label: "Hold expired", tone: "grey", text: "Payment wasn't completed in time, so the seats were released. You can book again." },
};
const PAYMENT_LABEL: Record<Booking["paymentStatus"], string> = {
  UNPAID: "Not paid", PARTIALLY_PAID: "Deposit paid", PAID: "Paid in full", REFUND_PENDING: "Refund in progress", REFUNDED: "Refunded",
};

export default function BookingStatus({ reference }: { reference: string }) {
  const params = useSearchParams();
  const paymentResult = params.get("payment");
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(paymentResult === "success");
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    let t = params.get("t");
    try {
      if (t) localStorage.setItem(accessTokenKey(reference), t);
      else t = localStorage.getItem(accessTokenKey(reference));
    } catch {}
    setToken(t);
    if (!t) setError("Open this page from the link in your booking email.");
  }, [params, reference]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      attempts += 1;
      try {
        const d = await holidayApi<Response>(`/bookings/${encodeURIComponent(reference)}?t=${encodeURIComponent(token!)}`, { cache: "no-store" });
        if (cancelled) return;
        setData(d); setError("");
        // After returning from payment, the confirmation arrives by webhook a few seconds later.
        const settled = d.booking.status !== "HELD";
        if (paymentResult === "success" && !settled && attempts < 10) { timer = setTimeout(load, 3000); return; }
        setWaiting(false);
      } catch (e) {
        if (!cancelled) { setError(e instanceof Error ? e.message : "Could not load the booking"); setWaiting(false); }
      }
    }
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [token, reference, paymentResult]);

  async function pay() {
    if (!token) return;
    setPaying(true); setError("");
    try {
      const res = await holidayApi<{ paymentUrl: string }>(`/bookings/${encodeURIComponent(reference)}/pay`, { method: "POST", body: JSON.stringify({ t: token }) });
      window.location.assign(res.paymentUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the payment");
      setPaying(false);
    }
  }

  if (!data) {
    return error
      ? <div className="hol-panel"><h1 className="hol-book-title">Booking {reference}</h1><div className="hol-alert" role="alert">{error}</div><a href="/holidays" className="tc-btn tc-btn-dark">Browse holidays</a></div>
      : <div className="hol-panel hol-skeleton" style={{ height: 320 }} aria-busy="true" aria-label="Loading booking" />;
  }

  const b = data.booking;
  const st = STATUS[b.status];
  const due = b.nextPayment;
  return (
    <div className="hol-status">
      {paymentResult === "failed" && b.status === "HELD" && <div className="hol-alert" role="alert">The payment didn&apos;t go through. No money was taken. You can try again below.</div>}
      {waiting && <div className="hol-note" role="status">Confirming your payment… this takes a few seconds.</div>}

      <header className={`hol-status-head tone-${st.tone}`}>
        {data.package?.heroImage && (/* eslint-disable-next-line @next/next/no-img-element */ <img src={data.package.heroImage} alt="" />)}
        <div>
          <span className="hol-status-badge">{st.label}</span>
          <h1>{b.packageTitle}</h1>
          <p>Booking reference <strong>{b.reference}</strong></p>
          <p className="hol-status-text">{st.text}</p>
        </div>
      </header>

      <div className="hol-status-grid">
        <section className="hol-panel" aria-labelledby="pay">
          <h2 id="pay">Payment</h2>
          <dl className="hol-kv">
            <div><dt>Status</dt><dd>{PAYMENT_LABEL[b.paymentStatus]}</dd></div>
            <div><dt>Total</dt><dd>{formatMoney(b.payableAmount, b.currency)}</dd></div>
            <div><dt>Paid</dt><dd>{formatMoney(b.paidAmount, b.currency)}</dd></div>
            {b.outstandingAmount > 0 && b.status !== "CANCELLED" && <div><dt>Outstanding</dt><dd><strong>{formatMoney(b.outstandingAmount, b.currency)}</strong></dd></div>}
            {b.balanceDueDate && b.paymentStatus === "PARTIALLY_PAID" && <div><dt>Balance due by</dt><dd>{formatDate(b.balanceDueDate)}</dd></div>}
            {b.refundAmount > 0 && <div><dt>Refund</dt><dd>{formatMoney(b.refundAmount, b.currency)}</dd></div>}
            {b.status === "HELD" && b.holdExpiresAt && <div><dt>Seats held until</dt><dd>{new Date(b.holdExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</dd></div>}
          </dl>
          {due && (b.status === "HELD" || b.status === "CONFIRMED") && (
            <button type="button" className="tc-btn tc-btn-amber hol-btn-block" onClick={pay} disabled={paying || waiting}>
              {paying ? "Opening secure payment…" : `Pay ${due.kind === "DEPOSIT" ? "deposit " : due.kind === "BALANCE" ? "balance " : ""}${formatMoney(due.amount, b.currency)}`}
            </button>
          )}
          {b.status === "EXPIRED" && data.package && <a className="tc-btn tc-btn-dark hol-btn-block" href={`/holidays/${data.package.slug}`}>Book again</a>}
          {error && <div className="hol-alert" role="alert">{error}</div>}
        </section>

        <section className="hol-panel" aria-labelledby="trip">
          <h2 id="trip">Your trip</h2>
          <dl className="hol-kv">
            <div><dt>Dates</dt><dd>{formatDate(b.travelDate)} – {formatDate(b.returnDate)}</dd></div>
            <div><dt>Travellers</dt><dd>{b.paxCount}{b.rooms.reduce((n, r) => n + r.infants, 0) ? ` + ${b.rooms.reduce((n, r) => n + r.infants, 0)} infant(s)` : ""}</dd></div>
            <div><dt>Rooms</dt><dd>{b.rooms.map((r) => titleCase(r.roomType)).join(", ")}</dd></div>
            {b.addons.length > 0 && <div><dt>Extras</dt><dd>{b.addons.map((a) => a.name).join(", ")}</dd></div>}
            <div><dt>Lead contact</dt><dd>{b.contact.name}<br /><small>{b.contact.email} · {b.contact.phone}</small></dd></div>
          </dl>
          {b.travellers && b.travellers.length > 0 && (
            <><h3>Travellers</h3><ul className="hol-plain">{b.travellers.map((t, i) => <li key={i}>{[t.title, t.firstName, t.lastName].filter(Boolean).join(" ")}</li>)}</ul></>
          )}
        </section>

        <section className="hol-panel" aria-labelledby="price">
          <h2 id="price">Price breakdown</h2>
          <table className="hol-table hol-lines">
            <tbody>{b.priceLines.map((l, i) => <tr key={i}><td>{l.label}{l.quantity > 1 && l.kind !== "TAX" ? <small> × {l.quantity}</small> : null}</td><td>{formatMoney(l.amount, b.currency)}</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">Total</th><td>{formatMoney(b.totalAmount, b.currency)}</td></tr></tfoot>
          </table>
          {data.package && data.package.cancellationPolicy.length > 0 && (
            <ul className="hol-tiers">
              {[...data.package.cancellationPolicy].sort((a, c) => c.daysBefore - a.daysBefore).map((t) => <li key={t.daysBefore}>{t.refundPercent}% refund if cancelled {t.daysBefore}+ days before travel</li>)}
            </ul>
          )}
          <p className="hol-fine">Need a change or cancellation? <a href="/support">Contact support</a> with reference {b.reference}.</p>
        </section>

        {(b.status === "CONFIRMED" || b.status === "COMPLETED") && token && <ReviewForm reference={b.reference} token={token} />}
      </div>

      {data.package && <p><a className="text-link" href={`/holidays/${data.package.slug}`}>View the full itinerary →</a></p>}
    </div>
  );
}

function ReviewForm({ reference, token }: { reference: string; token: string }) {
  const [rating, setRating] = useState(5);
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending"); setErr("");
    try {
      const r = await holidayApi<{ message: string }>(`/bookings/${encodeURIComponent(reference)}/review`, {
        method: "POST",
        body: JSON.stringify({ t: token, rating, title: String(f.get("title") ?? "").trim() || undefined, body: String(f.get("body") ?? "").trim() }),
      });
      setMsg(r.message); setState("done");
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Could not send your review"); setState("idle"); }
  }

  return (
    <section className="hol-panel" aria-labelledby="rev">
      <h2 id="rev">Review your holiday</h2>
      {state === "done" ? <div className="hol-success" role="status">{msg}</div> : (
        <form className="hol-form" onSubmit={submit}>
          <fieldset className="hol-star-input">
            <legend>Your rating</legend>
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className={n <= rating ? "is-on" : ""}>
                <input type="radio" className="sr-only" name="rating" checked={rating === n} onChange={() => setRating(n)} />
                <span aria-hidden="true">★</span><span className="sr-only">{n} star{n > 1 ? "s" : ""}</span>
              </label>
            ))}
          </fieldset>
          <label className="hol-field"><span>Title (optional)</span><input name="title" maxLength={120} /></label>
          <label className="hol-field"><span>Your review</span><textarea name="body" rows={4} minLength={10} maxLength={2000} required /></label>
          {err && <div className="hol-alert" role="alert">{err}</div>}
          <button className="tc-btn tc-btn-dark" type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Submit review"}</button>
        </form>
      )}
    </section>
  );
}
