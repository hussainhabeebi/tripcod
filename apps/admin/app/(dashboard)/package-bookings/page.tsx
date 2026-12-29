"use client";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ui } from "../../../lib/ui";
import { Badge, Notice, fmtDate, fmtDateTime, fmtMoney, label, pkgApi, table, tableWrap } from "../../../lib/packages";

interface BookingRow {
  id: string; reference: string; externalReference: string | null; packageId: string; packageTitle: string; departureId: string | null;
  travelDate: string; returnDate: string; channel: string; status: string; paymentStatus: string; paymentPlan: string;
  paxCount: number; currency: string; totalAmount: number; paidAmount: number; payableAmount: number; outstandingAmount: number;
  agentCommission: number; refundAmount: number; balanceDueDate: string | null; holdExpiresAt: string | null;
  contact: { name: string; email: string; phone: string }; createdAt: string;
  dateChangeRequest: { travelDate: string } | null;
}

const STATUSES = ["", "HELD", "CONFIRMED", "COMPLETED", "CANCELLED", "EXPIRED"];
const PAY = ["", "UNPAID", "PARTIALLY_PAID", "PAID", "REFUND_PENDING", "REFUNDED"];
const CHANNELS = ["", "B2C_WEB", "B2B_PORTAL", "PARTNER_API", "OFFLINE"];
const CHANNEL_LABEL: Record<string, string> = { B2C_WEB: "Website", B2B_PORTAL: "Agency", PARTNER_API: "Partner API", OFFLINE: "Offline" };

export default function PackageBookingsPage() {
  return <Suspense fallback={<p style={ui.muted}>Loading…</p>}><Bookings /></Suspense>;
}

function Bookings() {
  const params = useSearchParams();
  const [f, setF] = useState({ request: "", status: "", paymentStatus: "", channel: "", q: "", from: "", to: "", departureId: params.get("departureId") ?? "", packageId: params.get("packageId") ?? "" });
  const [rows, setRows] = useState<BookingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState("");

  async function load(filters = f) {
    setLoading(true); setError("");
    try {
      const p = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]);
      setRows((await pkgApi<{ bookings: BookingRow[] }>(`/api/admin/package-bookings?${p}`)).bookings);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const upd = (k: keyof typeof f, v: string) => { const next = { ...f, [k]: v }; setF(next); if (k !== "q") void load(next); };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={ui.h1}>Package bookings</h1>
          <p style={ui.sub}>Holiday bookings from the website, agencies, partner API and offline sales.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={ui.ghost} disabled={checking} title="Ask Nomod about every unpaid payment link from the last 3 days" onClick={async () => {
            setChecking(true); setCheckMsg(""); setError("");
            try {
              const r = await pkgApi<{ checked: number; paid: number; errors: number }>("/api/admin/package-bookings/check-payments", { method: "POST" });
              setCheckMsg(`Checked ${r.checked} unpaid payment link${r.checked === 1 ? "" : "s"} with Nomod: ${r.paid} found paid and confirmed${r.errors ? `, ${r.errors} couldn't be checked` : ""}.`);
              await load();
            } catch (e: any) { setError(e.message); } finally { setChecking(false); }
          }}>{checking ? "Checking with Nomod…" : "↻ Check payments with Nomod"}</button>
          <Link href="/package-bookings/new" style={{ ...ui.btn, background: "#FFB005", color: "#1e293b", textDecoration: "none" }}>+ Offline booking</Link>
        </div>
      </div>
      {checkMsg && <div style={ui.ok}>{checkMsg}</div>}

      <form onSubmit={(e) => { e.preventDefault(); void load(); }} style={{ ...ui.card, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ ...ui.label, flex: "1 1 200px" }}>Search<input style={ui.input} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Reference, name, email, phone, package" /></label>
        <label style={ui.label}>Status<select style={ui.input} value={f.status} onChange={(e) => upd("status", e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{s ? label(s) : "All"}</option>)}</select></label>
        <label style={ui.label}>Requests<select style={ui.input} value={f.request} onChange={(e) => upd("request", e.target.value)}><option value="">All</option><option value="DATE_CHANGE">Date change requested</option></select></label>
        <label style={ui.label}>Payment<select style={ui.input} value={f.paymentStatus} onChange={(e) => upd("paymentStatus", e.target.value)}>{PAY.map((s) => <option key={s} value={s}>{s ? label(s) : "All"}</option>)}</select></label>
        <label style={ui.label}>Channel<select style={ui.input} value={f.channel} onChange={(e) => upd("channel", e.target.value)}>{CHANNELS.map((s) => <option key={s} value={s}>{s ? CHANNEL_LABEL[s] : "All"}</option>)}</select></label>
        <label style={ui.label}>Travel from<input type="date" style={ui.input} value={f.from} onChange={(e) => upd("from", e.target.value)} /></label>
        <label style={ui.label}>Travel to<input type="date" style={ui.input} value={f.to} onChange={(e) => upd("to", e.target.value)} /></label>
        <button type="submit" style={ui.btn}>Search</button>
        {(f.departureId || f.packageId) && <button type="button" style={ui.ghost} onClick={() => upd(f.departureId ? "departureId" : "packageId", "")}>Clear {f.departureId ? "departure" : "package"} filter ✕</button>}
      </form>

      <Notice error={error} />
      <div style={ui.card}>
        {loading ? <p style={ui.muted}>Loading…</p> : !rows.length ? <p style={ui.muted}>No bookings found.</p> : (
          <div style={tableWrap}>
            <table style={{ ...table, minWidth: 1050 }}>
              <thead><tr>{["Reference", "Package", "Travel", "Customer", "Pax", "Channel", "Status", "Payment", "Total", "Paid", "Due", "Booked"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>{rows.map((b) => (
                <tr key={b.id}>
                  <td style={ui.td}><Link href={`/package-bookings/${b.id}`} style={{ color: "#FFB005", fontWeight: 700, textDecoration: "none" }}>{b.reference}</Link>{b.externalReference && <div style={ui.muted}>{b.externalReference}</div>}</td>
                  <td style={ui.td}>{b.packageTitle}</td>
                  <td style={ui.td}>{fmtDate(b.travelDate)}</td>
                  <td style={ui.td}>{b.contact.name}<div style={ui.muted}>{b.contact.phone}</div></td>
                  <td style={ui.td}>{b.paxCount}</td>
                  <td style={ui.td}>{CHANNEL_LABEL[b.channel] ?? b.channel}</td>
                  <td style={ui.td}><Badge value={b.status} />{b.status === "HELD" && b.holdExpiresAt && <div style={ui.muted}>until {fmtDateTime(b.holdExpiresAt)}</div>}{b.dateChangeRequest && <div style={{ color: "#fbbf24", fontSize: 12, fontWeight: 700 }}>Date change → {fmtDate(b.dateChangeRequest.travelDate)}</div>}</td>
                  <td style={ui.td}><Badge value={b.paymentStatus} /></td>
                  <td style={ui.td}>{fmtMoney(b.totalAmount, b.currency)}</td>
                  <td style={ui.td}>{fmtMoney(b.paidAmount, b.currency)}</td>
                  <td style={ui.td}>{b.outstandingAmount > 0 && b.status !== "CANCELLED" && b.status !== "EXPIRED" ? <>{fmtMoney(b.outstandingAmount, b.currency)}{b.balanceDueDate && <div style={ui.muted}>by {fmtDate(b.balanceDueDate)}</div>}</> : "—"}</td>
                  <td style={ui.td}>{fmtDateTime(b.createdAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
