"use client";

import { useEffect, useState } from "react";
import { ApiError, apiCall, inr } from "../lib/customer-api";
import styles from "./trips.module.css";

// Holiday package bookings linked to the signed-in account (/api/profile/package-bookings).
// Changing the date and cancelling happen on each booking's page; finished or
// cancelled bookings can be removed from this list here.

type Holiday = {
  id: string; reference: string; packageTitle: string; travelDate: string; returnDate: string; paxCount: number;
  status: string; paymentStatus: string; currency: string; payableAmount: number; refundAmount: number; url: string;
  dateChangeRequest: { travelDate: string } | null;
  actions: { canCancel: boolean; canRequestDateChange: boolean; canRemove: boolean };
};

const STATUS: Record<string, { label: string; color: string; bg: string }> = {
  HELD: { label: "Awaiting payment", color: "#92400e", bg: "#fef3c7" }, CONFIRMED: { label: "Confirmed", color: "#166534", bg: "#dcfce7" },
  COMPLETED: { label: "Completed", color: "#1e40af", bg: "#dbeafe" }, CANCELLED: { label: "Cancelled", color: "#991b1b", bg: "#fee2e2" },
  EXPIRED: { label: "Hold expired", color: "#334155", bg: "#f1f5f9" },
};
const day = (v: string) => new Date(`${v}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function HolidayBookings() {
  const [rows, setRows] = useState<Holiday[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function load() {
    try { setRows((await apiCall<{ bookings: Holiday[] }>("/api/profile/package-bookings")).bookings); setError(""); }
    catch (e) { setError(e instanceof ApiError && (e.status === 401 || e.status === 403) ? "Please sign in again to see your holidays." : "We couldn’t load your holidays. Please try again."); }
  }
  useEffect(() => { void load(); }, []);

  async function remove(h: Holiday) {
    if (!confirm(`Delete ${h.reference} (${h.packageTitle}) from My Trips?`)) return;
    setBusy(h.id);
    try { await apiCall(`/api/profile/package-bookings/${h.id}`, { method: "DELETE" }); setRows((r) => r?.filter((x) => x.id !== h.id) ?? r); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not delete the booking"); }
    finally { setBusy(""); }
  }

  return <>
    <h2 style={{ fontSize: 20, margin: "0 0 12px" }}>Holiday packages</h2>
    {error && <div className={styles.error} role="alert">{error}</div>}
    {rows === null ? (!error && <div className={styles.message} role="status">Loading your holidays…</div>)
      : rows.length === 0 ? <section className={styles.message}>
        <span className={styles.emptyIcon} aria-hidden="true">🏝</span>
        <h2>No holiday bookings yet</h2>
        <p>Holiday packages you book while signed in will appear here.</p>
        <a className={styles.primaryAction} href="/holidays">Browse holidays</a>
      </section>
      : <div className={styles.list}>{rows.map((h) => {
        const s = STATUS[h.status] ?? { label: h.status, color: "#334155", bg: "#f1f5f9" };
        return <article key={h.id} className={styles.card}>
          <div className={styles.cardHead}>
            <div><span className={styles.cardEyebrow}><span aria-hidden="true">🏝</span> Holiday package</span><h2>{h.packageTitle}</h2></div>
            <span className={styles.status} style={{ color: s.color, backgroundColor: s.bg }}>{s.label}</span>
          </div>
          <p className={styles.summary}>{day(h.travelDate)} – {day(h.returnDate)} <span aria-hidden="true">·</span> {h.paxCount} traveller{h.paxCount === 1 ? "" : "s"}</p>
          {h.dateChangeRequest && <p className={styles.summary} style={{ color: "#92400e" }}>Date change to {day(h.dateChangeRequest.travelDate)} requested — awaiting our team</p>}
          <div className={styles.cardFoot}>
            <div className={styles.facts}>
              <span><small>Reference</small><strong>{h.reference}</strong></span>
              <span><small>Total amount</small><strong>{inr(h.payableAmount, h.currency)}</strong></span>
              {h.refundAmount > 0 && <span><small>Refund</small><strong>{inr(h.refundAmount, h.currency)}</strong></span>}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {h.actions.canRemove && <button type="button" className={styles.secondaryAction} disabled={busy === h.id} onClick={() => remove(h)}>Delete</button>}
              <a className={styles.secondaryAction} href={h.url}>{h.actions.canCancel || h.actions.canRequestDateChange ? "Change or cancel" : "View booking"} <span aria-hidden="true">→</span></a>
            </div>
          </div>
        </article>;
      })}</div>}
  </>;
}
