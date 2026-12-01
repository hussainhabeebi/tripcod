"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, fmtDate, money } from "../../../../../lib/api";
import { fmtDay, PKG_STATUS, ROOM_LABEL, type PackageBooking, type PaymentLink, type WalletPayment } from "../../../../../lib/packages";
import { useMe } from "../../../Shell";

const errText = (e: unknown) => (e instanceof ApiError ? `${e.message}${e.code ? ` (${e.code})` : ""}` : e instanceof Error ? e.message : "Something went wrong");

export default function PackageBookingPage() {
  const { reference } = useParams<{ reference: string }>();
  const { reload } = useMe();
  const [b, setB] = useState<PackageBooking | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "WALLET" | "LINK">("");
  const [payErr, setPayErr] = useState("");
  const [link, setLink] = useState<PaymentLink | null>(null);
  const [paid, setPaid] = useState<WalletPayment | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api<{ booking: PackageBooking }>(`/api/agent/packages/bookings/${encodeURIComponent(reference)}`).then((d) => setB(d.booking)).catch((e) => setError(errText(e)));
  }, [reference]);

  async function pay(payWith: "WALLET" | "LINK") {
    if (payWith === "WALLET" && b?.nextPayment && !confirm(`Pay ${money(b.nextPayment.amount, b.currency)} from your wallet?`)) return;
    setBusy(payWith); setPayErr("");
    try {
      const r = await api<{ booking: PackageBooking; payment?: PaymentLink; walletPayment?: WalletPayment }>(`/api/agent/packages/bookings/${encodeURIComponent(reference)}/pay`, { json: { payWith } });
      setB(r.booking);
      if (r.payment) setLink(r.payment);
      if (r.walletPayment) { setPaid(r.walletPayment); reload(); }
    } catch (err) { setPayErr(errText(err)); }
    finally { setBusy(""); }
  }

  if (error) return <div><a href="/packages/bookings">← Package bookings</a><div className="banner bad" style={{ marginTop: 12 }}>{error}</div></div>;
  if (!b) return <p className="empty"><span className="spin" /> Loading…</p>;
  const badge = (s: string) => <span className={`badge ${PKG_STATUS[s]?.cls ?? "b-grey"}`}>{PKG_STATUS[s]?.label ?? s}</span>;

  return (
    <div>
      <a href="/packages/bookings">← Package bookings</a>
      <div className="page-head" style={{ marginTop: 8 }}>
        <div><h1>{b.reference}</h1><p>{b.packageTitle} · {fmtDay(b.travelDate)} – {fmtDay(b.returnDate)}</p><div className="row">{badge(b.status)} {badge(b.paymentStatus)}</div></div>
      </div>

      {b.status === "HELD" && b.holdExpiresAt && <div className="banner warn">Seats are held until {fmtDate(b.holdExpiresAt, true)}. Pay before then or the hold is released.</div>}
      {b.status === "CANCELLED" && <div className="banner info">Cancelled{b.cancelReason ? `: ${b.cancelReason}` : ""}.{b.refundAmount > 0 ? ` Refund ${money(b.refundAmount, b.currency)}.` : ""}</div>}

      <div className="grid g2" style={{ alignItems: "start" }}>
        <div className="stack">
          <div className="card">
            <h2>Trip</h2>
            <dl className="kv">
              <dt>Package</dt><dd>{b.packageTitle}</dd>
              <dt>Dates</dt><dd>{fmtDay(b.travelDate)} – {fmtDay(b.returnDate)}</dd>
              <dt>Rooms</dt><dd>{b.rooms.map((r, i) => <div key={i}>{ROOM_LABEL[r.roomType]}: {r.adults} adult(s){r.childrenWithBed ? `, ${r.childrenWithBed} child with bed` : ""}{r.childrenNoBed ? `, ${r.childrenNoBed} child no bed` : ""}{r.infants ? `, ${r.infants} infant(s)` : ""}</div>)}</dd>
              {b.addons.length > 0 && <><dt>Add-ons</dt><dd>{b.addons.map((a) => `${a.name}${a.quantity > 1 ? ` × ${a.quantity}` : ""}`).join(", ")}</dd></>}
              <dt>Customer</dt><dd>{b.contact.name}<div className="muted small">{b.contact.email} · {b.contact.phone}</div></dd>
              {b.specialRequests && <><dt>Requests</dt><dd style={{ whiteSpace: "pre-line" }}>{b.specialRequests}</dd></>}
              <dt>Booked</dt><dd>{fmtDate(b.createdAt, true)}</dd>
            </dl>
          </div>
          <div className="card flush">
            <div style={{ padding: "14px 16px 0" }}><h2>Travellers</h2></div>
            {!b.travellers?.length ? <p className="empty">No traveller names on file.</p> : (
              <div className="table-wrap"><table className="t">
                <thead><tr><th>#</th><th>Name</th><th>Type</th></tr></thead>
                <tbody>{b.travellers.map((t, i) => <tr key={i}><td>{i + 1}</td><td>{[t.title, t.firstName, t.lastName].filter(Boolean).join(" ")}</td><td className="small">{t.type.toLowerCase()}</td></tr>)}</tbody>
              </table></div>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <h2>Price</h2>
            <table className="t"><tbody>
              {b.priceLines.map((l, i) => <tr key={i}><td className="small">{l.label}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</td><td className="num small">{money(l.amount, b.currency)}</td></tr>)}
              <tr><td><b>Selling total</b></td><td className="num"><b>{money(b.totalAmount, b.currency)}</b></td></tr>
              <tr><td className="small">Your commission</td><td className="num small">− {money(b.agentCommission, b.currency)}</td></tr>
              <tr><td><b>Net payable</b></td><td className="num"><b>{money(b.payableAmount, b.currency)}</b></td></tr>
              <tr><td className="small">Paid</td><td className="num small">{money(b.paidAmount, b.currency)}</td></tr>
              <tr><td><b>Outstanding</b></td><td className="num"><b>{money(b.outstandingAmount, b.currency)}</b></td></tr>
            </tbody></table>
            {b.promoCode && <p className="muted small" style={{ margin: "6px 0 0" }}>Promo {b.promoCode}{b.discountAmount ? `: − ${money(b.discountAmount, b.currency)}` : ""}</p>}
            {(b.tcsAmount ?? 0) > 0 && <p className="muted small" style={{ margin: "6px 0 0" }}>Includes TCS {money(b.tcsAmount ?? 0, b.currency)}, claimable by the customer in their tax return.</p>}
            <p className="muted small" style={{ margin: "6px 0 0" }}>The voucher, invoice and itinerary are emailed to the customer when the booking is confirmed.</p>
            {b.balanceDueDate && b.outstandingAmount > 0 && <p className="muted small">Balance due by {fmtDay(b.balanceDueDate)}.</p>}
          </div>

          {b.nextPayment && (
            <div className="card stack">
              <h2>{b.nextPayment.kind === "BALANCE" ? "Pay balance" : b.nextPayment.kind === "DEPOSIT" ? "Pay deposit" : "Pay"}: {money(b.nextPayment.amount, b.currency)}</h2>
              <div className="row">
                <button className="btn primary" disabled={!!busy} onClick={() => pay("WALLET")}>{busy === "WALLET" ? "Paying…" : "Pay from wallet"}</button>
                <button className="btn" disabled={!!busy} onClick={() => pay("LINK")}>{busy === "LINK" ? "Creating…" : "Get payment link"}</button>
              </div>
              {payErr && <div className="banner bad">{payErr}</div>}
            </div>
          )}
          {paid && <div className="banner ok">Paid {money(paid.paid, b.currency)} from your wallet. Wallet balance: {money(paid.walletBalance, b.currency)}.</div>}
          {link && (
            <div className="card stack">
              <p style={{ margin: 0 }}>Payment link for {money(link.amount, link.currency)}. Send it to your customer.</p>
              <div className="row" style={{ flexWrap: "nowrap" }}>
                <input className="in" readOnly value={link.paymentUrl} style={{ flex: 1 }} onFocus={(e) => e.currentTarget.select()} />
                <button className="btn" onClick={() => { void navigator.clipboard.writeText(link.paymentUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>{copied ? "Copied" : "Copy"}</button>
              </div>
              <a className="btn sm" href={link.paymentUrl} target="_blank" rel="noopener noreferrer" style={{ alignSelf: "flex-start" }}>Open payment page ↗</a>
            </div>
          )}
          <p className="muted small">To change or cancel this booking, <a href={`/requests/new?type=SUPPORT`}>contact our team</a> with reference {b.reference}.</p>
        </div>
      </div>
    </div>
  );
}
