"use client";
import Link from "next/link";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { useParams, useRouter } from "next/navigation";
import { ui } from "../../../../lib/ui";
import { Badge, Field, Notice, copy, danger, fmtDate, fmtDateTime, fmtMoney, grid, label, openAuthedDocument, pkgApi, small, table, tableWrap, textarea } from "../../../../lib/packages";

interface Traveller { type: "ADULT" | "CHILD" | "INFANT"; title?: string; firstName: string; lastName: string; dob?: string; gender?: "M" | "F"; nationality?: string; passportNumber?: string; passportExpiry?: string }
interface Booking {
  id: string; reference: string; externalReference: string | null; packageTitle: string; travelDate: string; returnDate: string; channel: string;
  status: string; paymentStatus: string; paymentPlan: string; paxCount: number; currency: string;
  rooms: { roomType: string; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }[];
  addons: { name: string; quantity: number; amount: number }[]; priceLines: { label: string; quantity: number; unitPrice: number; amount: number; kind: string }[];
  totalAmount: number; depositAmount: number; paidAmount: number; agentCommission: number; payableAmount: number; outstandingAmount: number; refundAmount: number;
  balanceDueDate: string | null; nextPayment: { kind: string; amount: number } | null; holdExpiresAt: string | null;
  contact: { name: string; email: string; phone: string }; specialRequests: string | null; travellers: Traveller[]; internalNotes: string | null;
  agentId: string | null; partnerApiKeyId: string | null; cancelledAt: string | null; cancelReason: string | null; confirmedAt: string | null; createdAt: string;
  promoCode: string | null; discountAmount: number; hotelTier: string | null; tcsAmount: number; nationality: string | null;
  costAmount?: number; affiliateCode?: string | null; marketingOptIn?: boolean; consentAt?: string | null; margin?: number | null;
  departureId: string | null; dateChangeRequest: { travelDate: string; departureId: string | null; reason: string | null; requestedAt: string } | null;
}
interface Payment { id: string; gateway: string; kind: string; amount: string; currency: string; status: string; paymentUrl: string | null; gatewayPaymentId: string | null; note: string | null; createdAt: string }
interface Detail {
  booking: Booking; payments: Payment[]; package: { slug: string; title: string } | null; bookingUrl: string; suggestedRefund: { refundPercent: number; refundAmount: number };
  actions: { canChangeDate: boolean; canReviewDateChange: boolean; canDelete: boolean };
  departures: { id: string; startDate: string; endDate: string; seatsLeft: number }[];
}

const kv: CSSProperties = { display: "grid", gridTemplateColumns: "150px 1fr", gap: "6px 12px", fontSize: 13 };
const k: CSSProperties = { color: "#64748b" };
const v: CSSProperties = { color: "#e2e8f0" };
const CHANNEL_LABEL: Record<string, string> = { B2C_WEB: "Website", B2B_PORTAL: "Agency portal", PARTNER_API: "Partner API", OFFLINE: "Offline" };

function cleanTraveller(t: Traveller): Traveller {
  const out: Traveller = { type: t.type, firstName: t.firstName.trim(), lastName: t.lastName.trim() };
  if (t.title?.trim()) out.title = t.title.trim();
  if (t.dob) out.dob = t.dob;
  if (t.gender) out.gender = t.gender;
  if (t.nationality?.trim().length === 2) out.nationality = t.nationality.trim().toUpperCase();
  if (t.passportNumber?.trim()) out.passportNumber = t.passportNumber.trim();
  if (t.passportExpiry) out.passportExpiry = t.passportExpiry;
  return out;
}

export default function PackageBookingPage() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [notes, setNotes] = useState("");
  const [travellers, setTravellers] = useState<Traveller[]>([]);
  const [contact, setContact] = useState({ name: "", email: "", phone: "" });
  const [pay, setPay] = useState({ amount: "", note: "" });
  const [cancel, setCancel] = useState({ open: false, reason: "", refund: "" });
  const [refundNote, setRefundNote] = useState("");
  const [move, setMove] = useState({ open: false, departureId: "", travelDate: "", diff: "", note: "" });
  const [review, setReview] = useState({ diff: "", note: "" });
  const router = useRouter();

  const load = useCallback(async () => {
    try {
      const x = await pkgApi<Detail>(`/api/admin/package-bookings/${id}`);
      setD(x); setNotes(x.booking.internalNotes ?? ""); setTravellers(x.booking.travellers ?? []); setContact(x.booking.contact);
      setCancel((c) => ({ ...c, refund: String(x.suggestedRefund.refundAmount) }));
    } catch (e: any) { setError(e.message); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<any>, done: string | ((r: any) => string)) {
    setBusy(true); setError(""); setOk("");
    try { const r = await fn(); setOk(typeof done === "string" ? done : done(r)); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  if (!d) return <div><Link href="/package-bookings" style={{ color: "#94a3b8", fontSize: 13 }}>← Package bookings</Link><Notice error={error} />{!error && <p style={ui.muted}>Loading…</p>}</div>;
  const b = d.booking;
  const active = b.status === "HELD" || b.status === "CONFIRMED";
  const pathId = b.id;

  return (
    <div>
      <Link href="/package-bookings" style={{ color: "#94a3b8", fontSize: 13, textDecoration: "none" }}>← Package bookings</Link>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", margin: "8px 0 4px" }}>
        <h1 style={{ ...ui.h1, margin: 0 }}>{b.reference}</h1><Badge value={b.status} /><Badge value={b.paymentStatus} />
      </div>
      <p style={ui.sub}>{b.packageTitle} · {fmtDate(b.travelDate)} – {fmtDate(b.returnDate)} · {CHANNEL_LABEL[b.channel] ?? b.channel}{b.externalReference ? ` · partner ref ${b.externalReference}` : ""}</p>

      <Notice error={error} ok={ok} />

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        {active && b.nextPayment && <button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b" }} disabled={busy}
          onClick={() => run(async () => { const r = await pkgApi<{ paymentUrl: string; amount: number; kind: string }>(`/api/admin/package-bookings/${pathId}/payment-link`, { method: "POST" }); setLink(r.paymentUrl); copy(r.paymentUrl); return r; },
            (r) => `Payment link for ${fmtMoney(r.amount, b.currency)} (${String(r.kind).toLowerCase()}) copied to clipboard`)}>Send payment link</button>}
        {d.payments.some((p) => p.gateway === "NOMOD" && (p.status === "PENDING" || p.status === "FAILED")) && <button style={ui.ghost} disabled={busy}
          onClick={() => run(() => pkgApi<{ results: { outcome: string; error?: string }[] }>(`/api/admin/package-bookings/${pathId}/check-payment`, { method: "POST" }), (r) => {
            const paid = r.results.filter((x: { outcome: string }) => x.outcome === "PAID").length;
            const err = r.results.find((x: { outcome: string; error?: string }) => x.outcome === "ERROR")?.error;
            return paid ? `Nomod confirms the payment — booking updated` : err ? `Couldn't check with Nomod: ${err}` : "Nomod shows no completed payment on this booking's links yet";
          })}>↻ Check payment with Nomod</button>}
        <button style={ui.ghost} onClick={() => { copy(d.bookingUrl); setOk("Customer booking page link copied"); }}>Copy customer link</button>
        {(["voucher", "invoice", "itinerary"] as const).map((kind) => (
          <button key={kind} style={ui.ghost} disabled={kind === "voucher" && !["CONFIRMED", "COMPLETED"].includes(b.status)}
            title={kind === "voucher" && !["CONFIRMED", "COMPLETED"].includes(b.status) ? "Available once the booking is confirmed" : undefined}
            onClick={() => { setError(""); void openAuthedDocument(`/api/admin/package-ops/docs/${pathId}/${kind}`).catch((e) => setError(e.message)); }}>
            {kind === "voucher" ? "🎫 Voucher" : kind === "invoice" ? "🧾 Invoice" : "🗺️ Itinerary"}
          </button>
        ))}
        {d.package && <Link href={`/packages`} style={{ ...ui.ghost, textDecoration: "none" }}>Package</Link>}
        {d.actions.canChangeDate && <button style={ui.ghost} onClick={() => setMove({ ...move, open: !move.open, departureId: "", travelDate: "" })}>📅 Change date</button>}
        {active && <button style={danger} onClick={() => setCancel({ ...cancel, open: !cancel.open })}>Cancel booking</button>}
        {d.actions.canDelete && <button style={danger} disabled={busy} onClick={() => {
          if (!confirm(`Delete ${b.reference} permanently? Its payment records are deleted too. This can't be undone.`)) return;
          setBusy(true); setError("");
          pkgApi(`/api/admin/package-bookings/${pathId}`, { method: "DELETE" }).then(() => router.push("/package-bookings")).catch((e) => { setError(e.message); setBusy(false); });
        }}>🗑 Delete booking</button>}
      </div>
      {link && <div style={{ ...ui.ok, wordBreak: "break-all" }}>Payment link: <a href={link} target="_blank" rel="noopener noreferrer" style={{ color: "#86efac" }}>{link}</a></div>}

      {b.dateChangeRequest && d.actions.canReviewDateChange && (
        <div style={{ ...ui.card, borderColor: "#78350f" }}>
          <h2 style={ui.h2}>Customer asks to change the date</h2>
          <p style={ui.text}>From <strong>{fmtDate(b.travelDate)}</strong> to <strong>{fmtDate(b.dateChangeRequest.travelDate)}</strong>
            {b.dateChangeRequest.reason ? <> — “{b.dateChangeRequest.reason}”</> : null} <span style={ui.muted}>· asked {fmtDateTime(b.dateChangeRequest.requestedAt)}</span></p>
          <p style={ui.muted}>Re-check hotels and flights first. A price difference is added to (or, if negative, taken off) the total; the customer pays any extra through the usual payment link.</p>
          <div style={{ ...grid(220), marginTop: 10 }}>
            <Field label={`Price difference (${b.currency}, optional)`}><input type="number" step="0.01" style={ui.input} value={review.diff} placeholder="0" onChange={(e) => setReview({ ...review, diff: e.target.value })} /></Field>
            <Field label="Note to customer (optional)"><input style={ui.input} value={review.note} onChange={(e) => setReview({ ...review, note: e.target.value })} /></Field>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <button style={ui.btn} disabled={busy} onClick={() => {
              if (!confirm(`Move ${b.reference} to ${fmtDate(b.dateChangeRequest!.travelDate)}?`)) return;
              void run(() => pkgApi(`/api/admin/package-bookings/${pathId}/date-change/approve`, { method: "POST", body: { priceDifference: Number(review.diff) || 0, note: review.note.trim() || undefined } }), "Date change approved — customer emailed").then(() => setReview({ diff: "", note: "" }));
            }}>Approve new date</button>
            <button style={danger} disabled={busy} onClick={() => void run(() => pkgApi(`/api/admin/package-bookings/${pathId}/date-change/decline`, { method: "POST", body: { note: review.note.trim() || undefined } }), "Date change declined — customer emailed").then(() => setReview({ diff: "", note: "" }))}>Decline</button>
          </div>
        </div>
      )}

      {move.open && d.actions.canChangeDate && (
        <div style={ui.card}>
          <h2 style={ui.h2}>Change travel date</h2>
          <p style={ui.muted}>Currently {fmtDate(b.travelDate)} – {fmtDate(b.returnDate)}. {b.departureId ? "Seats move to the new departure." : "The trip length stays the same."} The customer is emailed.</p>
          <div style={{ ...grid(220), marginTop: 10 }}>
            {b.departureId ? (
              <Field label="New departure"><select style={ui.input} value={move.departureId} onChange={(e) => setMove({ ...move, departureId: e.target.value })}>
                <option value="">Choose…</option>
                {d.departures.filter((x) => x.id !== b.departureId).map((x) => <option key={x.id} value={x.id} disabled={x.seatsLeft < b.paxCount}>{fmtDate(x.startDate)} – {fmtDate(x.endDate)} · {x.seatsLeft} seats left</option>)}
              </select></Field>
            ) : (
              <Field label="New travel date"><input type="date" style={ui.input} value={move.travelDate} onChange={(e) => setMove({ ...move, travelDate: e.target.value })} /></Field>
            )}
            <Field label={`Price difference (${b.currency}, optional)`}><input type="number" step="0.01" style={ui.input} value={move.diff} placeholder="0" onChange={(e) => setMove({ ...move, diff: e.target.value })} /></Field>
            <Field label="Note to customer (optional)"><input style={ui.input} value={move.note} onChange={(e) => setMove({ ...move, note: e.target.value })} /></Field>
          </div>
          <button style={{ ...ui.btn, marginTop: 10 }} disabled={busy || !(b.departureId ? move.departureId : move.travelDate)} onClick={() =>
            void run(() => pkgApi(`/api/admin/package-bookings/${pathId}/change-date`, { method: "POST", body: {
              ...(b.departureId ? { departureId: move.departureId } : { travelDate: move.travelDate }),
              priceDifference: Number(move.diff) || 0, note: move.note.trim() || undefined,
            } }), "Travel date changed — customer emailed").then(() => setMove({ open: false, departureId: "", travelDate: "", diff: "", note: "" }))}>Change date</button>
        </div>
      )}

      {cancel.open && active && (
        <div style={{ ...ui.card, borderColor: "#7f1d1d" }}>
          <h2 style={ui.h2}>Cancel booking</h2>
          <p style={ui.muted}>Paid {fmtMoney(b.paidAmount, b.currency)}. Policy suggests {d.suggestedRefund.refundPercent}% → {fmtMoney(d.suggestedRefund.refundAmount, b.currency)}. Seats go back on sale.</p>
          <div style={{ ...grid(220), marginTop: 10 }}>
            <Field label="Reason"><input style={ui.input} value={cancel.reason} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })} /></Field>
            <Field label={`Refund (${b.currency})`}><input type="number" min={0} max={b.paidAmount} step="0.01" style={ui.input} value={cancel.refund} onChange={(e) => setCancel({ ...cancel, refund: e.target.value })} /></Field>
          </div>
          <button style={{ ...danger, marginTop: 10 }} disabled={busy || cancel.reason.trim().length < 2} onClick={() => {
            if (!confirm(`Cancel ${b.reference} with a refund of ${fmtMoney(Number(cancel.refund) || 0, b.currency)}?`)) return;
            void run(() => pkgApi(`/api/admin/package-bookings/${pathId}/cancel`, { method: "POST", body: { reason: cancel.reason.trim(), refundAmount: Number(cancel.refund) || 0 } }), "Booking cancelled").then(() => setCancel({ open: false, reason: "", refund: "" }));
          }}>Confirm cancellation</button>
        </div>
      )}

      <div style={grid(340)}>
        <div style={ui.card}>
          <h2 style={ui.h2}>Booking</h2>
          <div style={kv}>
            <span style={k}>Rooms</span><span style={v}>{b.rooms.map((r, i) => <div key={i}>{label(r.roomType)}: {r.adults} adult{r.adults > 1 ? "s" : ""}{r.childrenWithBed ? `, ${r.childrenWithBed} child w/ bed` : ""}{r.childrenNoBed ? `, ${r.childrenNoBed} child no bed` : ""}{r.infants ? `, ${r.infants} infant` : ""}</div>)}</span>
            <span style={k}>Travellers</span><span style={v}>{b.paxCount}</span>
            <span style={k}>Payment plan</span><span style={v}>{b.paymentPlan === "DEPOSIT" ? `Deposit ${fmtMoney(b.depositAmount, b.currency)}` : "Full payment"}</span>
            {b.balanceDueDate && <><span style={k}>Balance due</span><span style={v}>{fmtDate(b.balanceDueDate)}</span></>}
            {b.status === "HELD" && b.holdExpiresAt && <><span style={k}>Seats held until</span><span style={v}>{fmtDateTime(b.holdExpiresAt)}</span></>}
            {b.hotelTier && <><span style={k}>Hotel option</span><span style={v}>{b.hotelTier}</span></>}
            {b.promoCode && <><span style={k}>Promo code</span><span style={v}>{b.promoCode} (− {fmtMoney(b.discountAmount, b.currency)})</span></>}
            {b.nationality && <><span style={k}>Nationality</span><span style={v}>{b.nationality}</span></>}
            {b.affiliateCode && <><span style={k}>Affiliate</span><span style={v}>{b.affiliateCode}</span></>}
            <span style={k}>Consent</span><span style={v}>{b.consentAt ? `Terms & privacy accepted ${fmtDateTime(b.consentAt)}` : "Not recorded"}{b.marketingOptIn ? " · marketing opt-in" : " · no marketing"}</span>
            <span style={k}>Booked</span><span style={v}>{fmtDateTime(b.createdAt)}</span>
            {b.confirmedAt && <><span style={k}>Confirmed</span><span style={v}>{fmtDateTime(b.confirmedAt)}</span></>}
            {b.cancelledAt && <><span style={k}>Cancelled</span><span style={v}>{fmtDateTime(b.cancelledAt)} — {b.cancelReason}</span></>}
            {b.specialRequests && <><span style={k}>Special requests</span><span style={{ ...v, whiteSpace: "pre-wrap" }}>{b.specialRequests}</span></>}
          </div>
        </div>

        <div style={ui.card}>
          <h2 style={ui.h2}>Price</h2>
          <table style={{ width: "100%", borderCollapse: "collapse" }}><tbody>
            {b.priceLines.map((l, i) => <tr key={i}><td style={ui.td}>{l.label}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</td><td style={{ ...ui.td, textAlign: "right" }}>{fmtMoney(l.amount, b.currency)}</td></tr>)}
            <tr><td style={{ ...ui.td, fontWeight: 700 }}>Total</td><td style={{ ...ui.td, textAlign: "right", fontWeight: 700 }}>{fmtMoney(b.totalAmount, b.currency)}</td></tr>
            {b.agentCommission > 0 && <tr><td style={ui.td}>Agent commission</td><td style={{ ...ui.td, textAlign: "right" }}>− {fmtMoney(b.agentCommission, b.currency)}</td></tr>}
            <tr><td style={ui.td}>Paid</td><td style={{ ...ui.td, textAlign: "right", color: "#4ade80" }}>{fmtMoney(b.paidAmount, b.currency)}</td></tr>
            <tr><td style={ui.td}>Outstanding</td><td style={{ ...ui.td, textAlign: "right", color: b.outstandingAmount > 0 ? "#fbbf24" : "#e2e8f0" }}>{fmtMoney(b.outstandingAmount, b.currency)}</td></tr>
            {b.refundAmount > 0 && <tr><td style={ui.td}>Refund</td><td style={{ ...ui.td, textAlign: "right", color: "#fb923c" }}>{fmtMoney(b.refundAmount, b.currency)}</td></tr>}
            {b.tcsAmount > 0 && <tr><td style={ui.td}><span style={ui.muted}>incl. TCS collected</span></td><td style={{ ...ui.td, textAlign: "right" }}>{fmtMoney(b.tcsAmount, b.currency)}</td></tr>}
            {(b.costAmount ?? 0) > 0 && <tr><td style={ui.td}><span style={ui.muted}>Supplier cost</span></td><td style={{ ...ui.td, textAlign: "right" }}>{fmtMoney(b.costAmount, b.currency)}</td></tr>}
            {b.margin != null && <tr><td style={ui.td}><span style={ui.muted}>Margin (before tax)</span></td><td style={{ ...ui.td, textAlign: "right", color: b.margin >= 0 ? "#4ade80" : "#f87171", fontWeight: 700 }}>{fmtMoney(b.margin, b.currency)}</td></tr>}
          </tbody></table>
        </div>
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>Payments</h2>
        <div style={tableWrap}>
          <table style={table}>
            <thead><tr>{["Date", "Type", "Method", "Amount", "Status", "Reference / note"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{d.payments.length ? d.payments.map((p) => (
              <tr key={p.id}>
                <td style={ui.td}>{fmtDateTime(p.createdAt)}</td><td style={ui.td}>{label(p.kind)}</td><td style={ui.td}>{label(p.gateway)}</td>
                <td style={ui.td}>{fmtMoney(p.amount, p.currency)}</td><td style={ui.td}><Badge value={p.status} /></td>
                <td style={{ ...ui.td, wordBreak: "break-all" }}>{p.gatewayPaymentId ?? ""}{p.note ? ` ${p.note}` : ""}{p.status === "PENDING" && p.paymentUrl && <button style={{ ...ui.ghost, ...small, marginLeft: 6 }} onClick={() => { copy(p.paymentUrl!); setOk("Link copied"); }}>Copy link</button>}</td>
              </tr>
            )) : <tr><td style={ui.td} colSpan={6}><span style={ui.muted}>No payments yet.</span></td></tr>}</tbody>
          </table>
        </div>
        {b.status !== "CANCELLED" && b.status !== "EXPIRED" && b.outstandingAmount > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginTop: 12 }}>
            <Field label={`Record payment received (${b.currency})`}><input type="number" min={0} step="0.01" style={ui.input} value={pay.amount} placeholder={String(b.outstandingAmount)} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
            <Field label="Note (bank ref, cash…)" style={{ flex: "1 1 220px" }}><input style={ui.input} value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></Field>
            <button style={ui.btn} disabled={busy || !(Number(pay.amount) > 0) || pay.note.trim().length < 2} onClick={() => {
              if (!confirm(`Record ${fmtMoney(Number(pay.amount), b.currency)} received for ${b.reference}?`)) return;
              void run(() => pkgApi(`/api/admin/package-bookings/${pathId}/payments`, { method: "POST", body: { amount: Number(pay.amount), note: pay.note.trim() } }), "Payment recorded").then(() => setPay({ amount: "", note: "" }));
            }}>Record payment</button>
          </div>
        )}
        {b.paymentStatus === "REFUND_PENDING" && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginTop: 12 }}>
            <Field label={`Refund of ${fmtMoney(b.refundAmount, b.currency)} paid — note`} style={{ flex: "1 1 260px" }}><input style={ui.input} value={refundNote} onChange={(e) => setRefundNote(e.target.value)} placeholder="Nomod refund id / bank ref" /></Field>
            <button style={ui.btn} disabled={busy || refundNote.trim().length < 2} onClick={() => run(() => pkgApi(`/api/admin/package-bookings/${pathId}/refund-complete`, { method: "POST", body: { note: refundNote.trim() } }), "Refund marked complete")}>Mark refund complete</button>
          </div>
        )}
      </div>

      <div style={grid(340)}>
        <div style={ui.card}>
          <h2 style={ui.h2}>Contact</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Field label="Name"><input style={ui.input} value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></Field>
            <Field label="Email"><input style={ui.input} value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></Field>
            <Field label="Phone"><input style={ui.input} value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} /></Field>
          </div>
          <button style={{ ...ui.ghost, marginTop: 10 }} disabled={busy} onClick={() => run(() => pkgApi(`/api/admin/package-bookings/${pathId}`, { method: "PATCH", body: { contact } }), "Contact saved")}>Save contact</button>
        </div>
        <div style={ui.card}>
          <h2 style={ui.h2}>Internal notes</h2>
          <textarea style={{ ...textarea, minHeight: 140, width: "100%" }} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Only visible to staff" />
          <button style={{ ...ui.ghost, marginTop: 10 }} disabled={busy} onClick={() => run(() => pkgApi(`/api/admin/package-bookings/${pathId}`, { method: "PATCH", body: { internalNotes: notes.trim() || null } }), "Notes saved")}>Save notes</button>
        </div>
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>Travellers</h2>
        <div style={tableWrap}>
          <table style={{ ...table, minWidth: 900 }}>
            <thead><tr>{["Type", "Title", "First name", "Last name", "Date of birth", "Gender", "Nationality", "Passport", "Expiry", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{travellers.map((t, i) => {
              const upd = (p: Partial<Traveller>) => setTravellers((all) => all.map((x, j) => j === i ? { ...x, ...p } : x));
              const inp = (f: keyof Traveller, w = 110, type = "text") => <input type={type} style={{ ...ui.input, width: w }} value={(t[f] as string) ?? ""} onChange={(e) => upd({ [f]: e.target.value } as Partial<Traveller>)} />;
              return <tr key={i}>
                <td style={ui.td}><select style={ui.input} value={t.type} onChange={(e) => upd({ type: e.target.value as Traveller["type"] })}>{["ADULT", "CHILD", "INFANT"].map((x) => <option key={x}>{x}</option>)}</select></td>
                <td style={ui.td}>{inp("title", 60)}</td><td style={ui.td}>{inp("firstName")}</td><td style={ui.td}>{inp("lastName")}</td>
                <td style={ui.td}>{inp("dob", 140, "date")}</td>
                <td style={ui.td}><select style={ui.input} value={t.gender ?? ""} onChange={(e) => upd({ gender: (e.target.value || undefined) as Traveller["gender"] })}><option value="">—</option><option value="M">M</option><option value="F">F</option></select></td>
                <td style={ui.td}>{inp("nationality", 60)}</td><td style={ui.td}>{inp("passportNumber")}</td><td style={ui.td}>{inp("passportExpiry", 140, "date")}</td>
                <td style={ui.td}><button style={{ ...danger, ...small }} onClick={() => setTravellers((all) => all.filter((_, j) => j !== i))}>✕</button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          <button style={ui.ghost} onClick={() => setTravellers((all) => [...all, { type: "ADULT", firstName: "", lastName: "" }])}>+ Add traveller</button>
          <button style={ui.btn} disabled={busy || travellers.some((t) => !t.firstName.trim() || !t.lastName.trim())}
            onClick={() => run(() => pkgApi(`/api/admin/package-bookings/${pathId}`, { method: "PATCH", body: { travellers: travellers.map(cleanTraveller) } }), "Travellers saved")}>Save travellers</button>
        </div>
      </div>
    </div>
  );
}
