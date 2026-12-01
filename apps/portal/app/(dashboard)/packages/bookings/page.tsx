"use client";

import { useEffect, useState } from "react";
import { api, money } from "../../../../lib/api";
import { fmtDay, PKG_STATUS, type PackageBooking } from "../../../../lib/packages";

const FILTERS = [["", "All"], ["HELD", "On hold"], ["CONFIRMED", "Confirmed"], ["COMPLETED", "Completed"], ["CANCELLED", "Cancelled"]] as const;

export default function PackageBookingsPage() {
  const [rows, setRows] = useState<PackageBooking[] | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ bookings: PackageBooking[] }>("/api/agent/packages/bookings").then((d) => setRows(d.bookings)).catch((e) => setError(e.message));
  }, []);

  const shown = (rows ?? []).filter((b) => !status || b.status === status);
  const badge = (s: string) => <span className={`badge ${PKG_STATUS[s]?.cls ?? "b-grey"}`}>{PKG_STATUS[s]?.label ?? s}</span>;

  return (
    <div>
      <a href="/packages">← Holiday packages</a>
      <div className="page-head" style={{ marginTop: 8 }}><div><h1>Package bookings</h1><p>Holidays booked by your agency. Amounts are net of your commission.</p></div>
        <a className="btn primary" href="/packages">+ Book a package</a></div>
      <div className="tabs">{FILTERS.map(([v, l]) => <button key={v} className={status === v ? "on" : ""} onClick={() => setStatus(v)}>{l}</button>)}</div>
      {error && <div className="banner bad">{error}</div>}
      <div className="card flush">
        {!rows ? <p className="empty"><span className="spin" /> Loading…</p> : shown.length === 0 ? <p className="empty">No package bookings yet.</p> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Reference</th><th>Package</th><th>Travel</th><th className="num">Travellers</th><th>Status</th><th>Payment</th><th className="num">Net payable</th><th className="num">Paid</th><th className="num">Outstanding</th></tr></thead>
            <tbody>{shown.map((b) => (
              <tr key={b.id}>
                <td><a href={`/packages/bookings/${b.reference}`}><b>{b.reference}</b></a><div className="muted small">{b.contact.name}</div></td>
                <td>{b.packageTitle}</td>
                <td className="small">{fmtDay(b.travelDate)}</td>
                <td className="num">{b.paxCount}</td>
                <td>{badge(b.status)}</td>
                <td>{badge(b.paymentStatus)}</td>
                <td className="num">{money(b.payableAmount, b.currency)}</td>
                <td className="num">{money(b.paidAmount, b.currency)}</td>
                <td className="num">{b.outstandingAmount > 0 ? <b>{money(b.outstandingAmount, b.currency)}</b> : "—"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
