"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ui } from "../../../lib/ui";
import { Badge, Notice, fmtDate, fmtDateTime, label, pkgApi, table, tableWrap } from "../../../lib/packages";

interface Entry {
  id: string; packageId: string; departureId: string | null; name: string; email: string; phone: string | null; pax: number;
  status: string; notifiedAt: string | null; createdAt: string; packageTitle: string; startDate: string | null;
}
const STATUSES = ["WAITING", "NOTIFIED", "CONVERTED", "CANCELLED"];
const COLORS: Record<string, string> = { WAITING: "PENDING", NOTIFIED: "QUOTED", CONVERTED: "SUCCESS", CANCELLED: "CLOSED" };

export default function PackageWaitlistPage() {
  return <Suspense fallback={<p style={ui.muted}>Loading…</p>}><Waitlist /></Suspense>;
}

function Waitlist() {
  const params = useSearchParams();
  const departureId = params.get("departureId") ?? "";
  const packageId = params.get("packageId") ?? "";
  const [status, setStatus] = useState("WAITING");
  const [rows, setRows] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  async function load(st = status) {
    setLoading(true); setError("");
    const q = new URLSearchParams();
    if (st) q.set("status", st);
    if (departureId) q.set("departureId", departureId);
    if (packageId) q.set("packageId", packageId);
    try { setRows((await pkgApi<{ waitlist: Entry[] }>(`/api/admin/package-ops/waitlist?${q}`)).waitlist); }
    catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [departureId, packageId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function change(id: string, st: string) {
    setError(""); setOk("");
    try { await pkgApi(`/api/admin/package-ops/waitlist/${id}`, { method: "PATCH", body: { status: st } }); setOk("Updated"); await load(); }
    catch (e: any) { setError(e.message); }
  }

  return (
    <div>
      <h1 style={ui.h1}>Waitlist</h1>
      <p style={ui.sub}>Customers waiting for seats on sold-out departures. When seats free up, the earliest entries that fit are emailed a booking link automatically (status “Notified”).</p>
      {(departureId || packageId) && <p style={ui.muted}>Filtered to one {departureId ? "departure" : "package"} · <a href="/package-waitlist" style={{ color: "#93c5fd" }}>show all</a></p>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "10px 0" }}>
        {["", ...STATUSES].map((s) => <button key={s} style={ui.chip(status === s)} onClick={() => { setStatus(s); void load(s); }}>{s ? label(s) : "All"}</button>)}
      </div>
      <Notice error={error} ok={ok} />
      <div style={ui.card}>
        <div style={tableWrap}>
          <table style={{ ...table, minWidth: 860 }}>
            <thead><tr>{["Joined", "Package / departure", "Name", "Contact", "Travellers", "Status", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{loading ? <tr><td style={ui.td} colSpan={7}><span style={ui.muted}>Loading…</span></td></tr> : rows.length ? rows.map((w) => (
              <tr key={w.id}>
                <td style={ui.td}>{fmtDateTime(w.createdAt)}</td>
                <td style={ui.td}>{w.packageTitle}<div style={ui.muted}>{w.startDate ? fmtDate(w.startDate) : "Any date"}</div></td>
                <td style={ui.td}>{w.name}</td>
                <td style={ui.td}><a href={`mailto:${w.email}`} style={{ color: "#93c5fd" }}>{w.email}</a>{w.phone && <div><a href={`https://wa.me/${w.phone.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" style={{ color: "#86efac" }}>{w.phone}</a></div>}</td>
                <td style={ui.td}>{w.pax}</td>
                <td style={ui.td}><Badge value={COLORS[w.status] ?? w.status} text={label(w.status)} />{w.notifiedAt && <div style={ui.muted}>offered {fmtDateTime(w.notifiedAt)}</div>}</td>
                <td style={ui.td}>
                  <select style={ui.input} value={w.status} onChange={(e) => change(w.id, e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
                </td>
              </tr>
            )) : <tr><td style={ui.td} colSpan={7}><span style={ui.muted}>Nobody on the waitlist.</span></td></tr>}</tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
