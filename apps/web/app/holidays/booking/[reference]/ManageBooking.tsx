"use client";

// Customer: ask to change the travel date, or cancel under the package's
// cancellation policy. Works from the booking link (no sign-in needed).

import { useState } from "react";
import { formatDate, formatMoney, holidayApi, type Booking, type BookingActions, type PackageDetail } from "../../lib";

type Mode = null | "date" | "cancel";

export function ManageBooking({ booking: b, actions, token, packageSlug, onChanged, reload }: {
  booking: Booking; actions: BookingActions; token: string; packageSlug: string | null;
  onChanged: (b: Booking) => void; reload: () => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [pkg, setPkg] = useState<PackageDetail | null>(null);
  const [departureId, setDepartureId] = useState("");
  const [travelDate, setTravelDate] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const ref = encodeURIComponent(b.reference);
  const pending = b.dateChangeRequest ?? actions.dateChangeRequest;

  if (!actions.canCancel && !actions.canRequestDateChange && !pending && !msg) return null;

  async function openDate() {
    setMode("date"); setErr(""); setMsg("");
    if (!pkg && packageSlug) {
      try { setPkg(await holidayApi<PackageDetail>(`/${encodeURIComponent(packageSlug)}`)); } catch { /* fall back to a date field */ }
    }
  }

  async function submitDate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await holidayApi<{ booking: Booking }>(`/bookings/${ref}/date-change`, {
        method: "POST", body: JSON.stringify({ t: token, ...(fixed ? { departureId } : { travelDate }), reason: reason.trim() || undefined }),
      });
      onChanged(r.booking); setMode(null); setReason("");
      setMsg("Date change requested. Our team will re-check hotels and flights and email you, including any difference in price.");
      await reload().catch(() => {});
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Could not send your request"); } finally { setBusy(false); }
  }

  async function submitCancel(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await holidayApi<{ booking: Booking; refundAmount: number }>(`/bookings/${ref}/cancel`, {
        method: "POST", body: JSON.stringify({ t: token, reason: reason.trim() || undefined }),
      });
      onChanged(r.booking); setMode(null); setReason("");
      setMsg(r.refundAmount > 0
        ? `Your booking is cancelled. A refund of ${formatMoney(r.refundAmount, b.currency)} goes back to your original payment method, usually within 5–10 working days.`
        : "Your booking is cancelled.");
      await reload().catch(() => {});
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Could not cancel the booking"); } finally { setBusy(false); }
  }

  const fixed = !!b.departureId || pkg?.type === "FIXED_DEPARTURE";
  const options = (pkg?.departures ?? []).filter((d) => d.id !== b.departureId && d.availability !== "CLOSED" && d.startDate > new Date().toISOString().slice(0, 10));
  const minDate = (() => { const d = new Date(); d.setDate(d.getDate() + Math.max(pkg?.booking?.minAdvanceDays ?? 1, 1)); return d.toISOString().slice(0, 10); })();
  const c = actions.cancellation;

  return (
    <section className="hol-panel" aria-labelledby="manage">
      <h2 id="manage">Change or cancel</h2>
      {pending && <div className="hol-note" role="status">You asked to move this trip to <strong>{formatDate(pending.travelDate)}</strong>. Our team will confirm by email.</div>}
      {msg && <div className="hol-success" role="status">{msg}</div>}

      {mode === null && (
        <div className="hol-docs">
          {actions.canRequestDateChange && <button type="button" className="tc-btn hol-btn-ghost" onClick={openDate}>Change travel date</button>}
          {actions.canCancel && <button type="button" className="tc-btn hol-btn-ghost" onClick={() => { setMode("cancel"); setErr(""); setMsg(""); }}>Cancel booking</button>}
        </div>
      )}
      {b.status === "HELD" && actions.canCancel && mode === null && <p className="hol-fine">To travel on another date before paying, cancel this booking and book the new date.</p>}

      {mode === "date" && (
        <form className="hol-form" onSubmit={submitDate}>
          {fixed ? (
            <label className="hol-field"><span>New departure</span>
              <select required value={departureId} onChange={(e) => setDepartureId(e.target.value)}>
                <option value="">{pkg ? (options.length ? "Choose a date…" : "No other departures are open") : "Loading dates…"}</option>
                {options.map((d) => <option key={d.id} value={d.id} disabled={d.seatsLeft < b.paxCount}>{formatDate(d.startDate)} – {formatDate(d.endDate)}{d.seatsLeft < b.paxCount ? " (not enough seats)" : ""}</option>)}
              </select>
            </label>
          ) : (
            <label className="hol-field"><span>New travel date</span><input type="date" required min={minDate} value={travelDate} onChange={(e) => setTravelDate(e.target.value)} /></label>
          )}
          <label className="hol-field"><span>Reason (optional)</span><input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <p className="hol-fine">Your booking stays on its current date until our team confirms the change. Hotel and flight prices may differ for the new date; we&apos;ll tell you any difference before moving it.</p>
          {err && <div className="hol-alert" role="alert">{err}</div>}
          <div className="hol-docs">
            <button className="tc-btn tc-btn-dark" type="submit" disabled={busy || (fixed ? !departureId : !travelDate)}>{busy ? "Sending…" : "Request date change"}</button>
            <button className="tc-btn hol-btn-ghost" type="button" onClick={() => setMode(null)}>Back</button>
          </div>
        </form>
      )}

      {mode === "cancel" && (
        <form className="hol-form" onSubmit={submitCancel}>
          <div className="hol-note" role="note">
            {b.paidAmount > 0 && c
              ? <>Under this package&apos;s cancellation policy you get <strong>{c.refundPercent}%</strong> of what you paid back: <strong>{formatMoney(c.refundAmount, b.currency)}</strong> of {formatMoney(b.paidAmount, b.currency)}.</>
              : <>Nothing has been paid on this booking, so there is no charge to cancel.</>}
            {" "}This can&apos;t be undone.
          </div>
          <label className="hol-field"><span>Reason (optional)</span><input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {err && <div className="hol-alert" role="alert">{err}</div>}
          <div className="hol-docs">
            <button className="tc-btn tc-btn-dark" type="submit" disabled={busy}>{busy ? "Cancelling…" : "Yes, cancel my booking"}</button>
            <button className="tc-btn hol-btn-ghost" type="button" onClick={() => setMode(null)}>Keep my booking</button>
          </div>
        </form>
      )}
    </section>
  );
}
