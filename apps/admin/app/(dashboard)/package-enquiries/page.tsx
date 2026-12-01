"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, Notice, fmtDateTime, label, pkgApi, small, textarea } from "../../../lib/packages";

interface Enquiry {
  id: string; packageId: string | null; packageTitle: string | null; packageSlug: string | null; name: string; email: string; phone: string;
  travelMonth: string | null; adults: number; children: number; budget: string | null; message: string | null; source: string;
  status: string; assignedToName: string | null; notes: string | null; createdAt: string;
}
const STATUSES = ["NEW", "CONTACTED", "QUOTED", "WON", "LOST"];

export default function PackageEnquiriesPage() {
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Enquiry[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  async function load(st = status) {
    setLoading(true); setError("");
    try {
      const d = await pkgApi<{ enquiries: Enquiry[] }>(`/api/admin/package-enquiries${st ? `?status=${st}` : ""}`);
      setRows(d.enquiries); setNotes(Object.fromEntries(d.enquiries.map((e) => [e.id, e.notes ?? ""])));
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function patch(id: string, body: Record<string, unknown>, done: string) {
    setError(""); setOk("");
    try { await pkgApi(`/api/admin/package-enquiries/${id}`, { method: "PATCH", body }); setOk(done); await load(); } catch (e: any) { setError(e.message); }
  }

  return (
    <div>
      <h1 style={ui.h1}>Package enquiries</h1>
      <p style={ui.sub}>Quote requests and questions from the website, agencies and the partner API.</p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {["", ...STATUSES].map((s) => <button key={s} style={ui.chip(status === s)} onClick={() => { setStatus(s); void load(s); }}>{s ? label(s) : "All"}</button>)}
      </div>
      <Notice error={error} ok={ok} />
      {loading ? <p style={ui.muted}>Loading…</p> : !rows.length ? <div style={ui.card}><p style={ui.muted}>No enquiries.</p></div> : rows.map((e) => (
        <div key={e.id} style={ui.card}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ color: "#f1f5f9" }}>{e.name}</strong><Badge value={e.status} />
                <span style={ui.muted}>{label(e.source)} · {fmtDateTime(e.createdAt)}</span>
              </div>
              <div style={{ ...ui.text, marginTop: 4 }}>
                <a href={`mailto:${e.email}`} style={{ color: "#93c5fd" }}>{e.email}</a> · <a href={`tel:${e.phone}`} style={{ color: "#93c5fd" }}>{e.phone}</a>
                {" · "}<a href={`https://wa.me/${e.phone.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" style={{ color: "#86efac" }}>WhatsApp</a>
              </div>
              <div style={{ ...ui.muted, marginTop: 4 }}>
                {e.packageTitle ? <>Package: <span style={{ color: "#e2e8f0" }}>{e.packageTitle}</span> · </> : "General enquiry · "}
                {e.adults} adult{e.adults === 1 ? "" : "s"}{e.children ? `, ${e.children} child${e.children === 1 ? "" : "ren"}` : ""}
                {e.travelMonth ? ` · ${e.travelMonth}` : ""}{e.budget ? ` · budget ${e.budget}` : ""}
                {e.assignedToName ? ` · assigned to ${e.assignedToName}` : ""}
              </div>
              {e.message && <p style={{ ...ui.text, marginTop: 8, whiteSpace: "pre-wrap" }}>{e.message}</p>}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "flex-start", flexWrap: "wrap" }}>
              <select style={ui.input} value={e.status} onChange={(x) => patch(e.id, { status: x.target.value }, "Status updated")}>
                {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
              </select>
              <button style={{ ...ui.ghost, ...small }} onClick={() => patch(e.id, { assignToMe: true }, "Assigned to you")}>Assign to me</button>
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
            <textarea style={{ ...textarea, minHeight: 50, flex: "1 1 260px" }} value={notes[e.id] ?? ""} placeholder="Notes (quote sent, follow-up…)"
              onChange={(x) => setNotes({ ...notes, [e.id]: x.target.value })} />
            <button style={{ ...ui.ghost, ...small }} disabled={(notes[e.id] ?? "") === (e.notes ?? "")} onClick={() => patch(e.id, { notes: (notes[e.id] ?? "").trim() || null }, "Notes saved")}>Save notes</button>
          </div>
        </div>
      ))}
    </div>
  );
}
