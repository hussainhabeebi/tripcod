"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, Field, Notice, copy, fmtMoney, grid, pkgApi, small, table, tableWrap } from "../../../lib/packages";

interface Affiliate { id: string; code: string; name: string; email: string | null; commissionPercent: number; isActive: boolean; link: string }
interface ReportRow { id: string; code: string; name: string; commissionPercent: number; isActive: boolean; totals: { currency: string; bookings: number; sales: number; preTaxSales: number; commission: number }[] }
const BLANK = { code: "", name: "", email: "", commissionPercent: "5", isActive: true };
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export default function PackageAffiliatesPage() {
  const [rows, setRows] = useState<Affiliate[]>([]);
  const [form, setForm] = useState(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [range, setRange] = useState({ from: daysAgo(90), to: daysAgo(0) });
  const [report, setReport] = useState<ReportRow[] | null>(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try { setRows((await pkgApi<{ affiliates: Affiliate[] }>("/api/admin/package-ops/affiliates")).affiliates); } catch (e: any) { setError(e.message); }
  }
  async function loadReport(r = range) {
    try { setReport((await pkgApi<{ affiliates: ReportRow[] }>(`/api/admin/package-ops/affiliates/report?from=${r.from}&to=${r.to}`)).affiliates); } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); void loadReport(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setOk("");
    try { await fn(); setOk(done); await load(); await loadReport(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const body = () => ({ code: form.code.trim(), name: form.name.trim(), email: form.email.trim() || null, commissionPercent: Number(form.commissionPercent) || 0, isActive: form.isActive });
  const save = () => run(async () => {
    if (editing) await pkgApi(`/api/admin/package-ops/affiliates/${editing}`, { method: "PATCH", body: body() });
    else await pkgApi("/api/admin/package-ops/affiliates", { method: "POST", body: body() });
    setShowForm(false); setEditing(null); setForm(BLANK);
  }, editing ? "Affiliate updated" : "Affiliate added");

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div><h1 style={ui.h1}>Affiliates</h1><p style={ui.sub}>Influencers and partner sites. Bookings made through their link (<code>?ref=CODE</code>) earn them commission on the pre-tax price.</p></div>
        <button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b" }} onClick={() => { setForm(BLANK); setEditing(null); setShowForm(true); }}>+ New affiliate</button>
      </div>
      <Notice error={error} ok={ok} />

      {showForm && (
        <div style={ui.card}>
          <h2 style={ui.h2}>{editing ? `Edit ${form.code}` : "New affiliate"}</h2>
          <div style={grid(200)}>
            <Field label="Code" hint="Used in the link"><input style={ui.input} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "") })} placeholder="TRAVELWITHASHA" /></Field>
            <Field label="Name"><input style={ui.input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Email"><input style={ui.input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Commission %"><input type="number" min={0} max={50} step="0.01" style={ui.input} value={form.commissionPercent} onChange={(e) => setForm({ ...form, commissionPercent: e.target.value })} /></Field>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#e2e8f0", fontSize: 13, marginTop: 12 }}>
            <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />Active
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button style={ui.btn} disabled={busy || form.code.length < 2 || form.name.trim().length < 2} onClick={save}>{busy ? "Saving…" : "Save"}</button>
            <button style={ui.ghost} onClick={() => { setShowForm(false); setEditing(null); }}>Cancel</button>
          </div>
        </div>
      )}

      <div style={ui.card}>
        <div style={tableWrap}>
          <table style={table}>
            <thead><tr>{["Code", "Name", "Commission", "Link", "Status", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{rows.length ? rows.map((a) => (
              <tr key={a.id}>
                <td style={ui.td}><strong style={{ fontFamily: "monospace" }}>{a.code}</strong></td>
                <td style={ui.td}>{a.name}{a.email && <div style={ui.muted}>{a.email}</div>}</td>
                <td style={ui.td}>{a.commissionPercent}%</td>
                <td style={{ ...ui.td, wordBreak: "break-all" }}><span style={ui.muted}>{a.link}</span> <button style={{ ...ui.ghost, ...small }} onClick={() => { copy(a.link); setOk("Link copied"); }}>Copy</button></td>
                <td style={ui.td}><Badge value={a.isActive ? "OPEN" : "CLOSED"} text={a.isActive ? "Active" : "Paused"} /></td>
                <td style={{ ...ui.td, whiteSpace: "nowrap" }}>
                  <button style={{ ...ui.ghost, ...small }} onClick={() => { setForm({ code: a.code, name: a.name, email: a.email ?? "", commissionPercent: String(a.commissionPercent), isActive: a.isActive }); setEditing(a.id); setShowForm(true); }}>Edit</button>{" "}
                  <button style={{ ...ui.ghost, ...small }} disabled={busy} onClick={() => run(() => pkgApi(`/api/admin/package-ops/affiliates/${a.id}`, { method: "PATCH", body: { isActive: !a.isActive } }), a.isActive ? "Paused" : "Activated")}>{a.isActive ? "Pause" : "Activate"}</button>
                </td>
              </tr>
            )) : <tr><td style={ui.td} colSpan={6}><span style={ui.muted}>No affiliates yet.</span></td></tr>}</tbody>
          </table>
        </div>
      </div>

      <div style={ui.card}>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 10 }}>
          <h2 style={{ ...ui.h2, margin: 0, flex: "1 1 200px" }}>Commission report</h2>
          <Field label="From"><input type="date" style={ui.input} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
          <Field label="To"><input type="date" style={ui.input} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
          <button style={ui.ghost} onClick={() => loadReport()}>Update</button>
        </div>
        <div style={tableWrap}>
          <table style={table}>
            <thead><tr>{["Affiliate", "Rate", "Bookings", "Sales", "Pre-tax sales", "Commission owed"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{report?.flatMap((a) => a.totals.length ? a.totals.map((t) => (
              <tr key={`${a.id}:${t.currency}`}>
                <td style={ui.td}>{a.name} <span style={ui.muted}>({a.code})</span></td><td style={ui.td}>{a.commissionPercent}%</td><td style={ui.td}>{t.bookings}</td>
                <td style={ui.td}>{fmtMoney(t.sales, t.currency)}</td><td style={ui.td}>{fmtMoney(t.preTaxSales, t.currency)}</td>
                <td style={{ ...ui.td, fontWeight: 700, color: "#FFB005" }}>{fmtMoney(t.commission, t.currency)}</td>
              </tr>
            )) : [<tr key={a.id}><td style={ui.td}>{a.name} <span style={ui.muted}>({a.code})</span></td><td style={ui.td}>{a.commissionPercent}%</td><td style={ui.td} colSpan={4}><span style={ui.muted}>No confirmed bookings in this period</span></td></tr>])}
            {report && !report.length && <tr><td style={ui.td} colSpan={6}><span style={ui.muted}>No affiliates.</span></td></tr>}</tbody>
          </table>
        </div>
        <p style={{ ...ui.muted, marginTop: 8 }}>Confirmed and completed bookings, by confirmation date. Pay commission outside Tripcod.</p>
      </div>
    </div>
  );
}
