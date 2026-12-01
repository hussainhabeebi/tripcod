"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, Notice, TYPE_LABEL, danger, fmtMoney, pkgApi, small, table, tableWrap } from "../../../lib/packages";

interface Row {
  id: string; slug: string; title: string; status: string; type: string; category: string; destinations: string[];
  nights: number; days: number; heroImage: string | null; featured: boolean; fromPrice: number | null; baseCurrency: string;
  b2cVisible: boolean; b2bVisible: boolean; apiVisible: boolean; viewCount: number; updatedAt: string;
  departures: { upcoming: number; seatsTotal: number; seatsSold: number };
  sales: { currency: string; bookings: number; revenue: number }[];
}

export default function PackagesPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  async function load(query = q, st = status) {
    setLoading(true); setError("");
    try {
      const p = new URLSearchParams();
      if (st) p.set("status", st);
      if (query.trim()) p.set("q", query.trim());
      const d = await pkgApi<{ packages: Row[] }>(`/api/admin/packages?${p}`);
      setRows(d.packages);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn: () => Promise<any>, done: string) {
    setError(""); setOk("");
    try { const r = await fn(); setOk(r?.message ?? done); await load(); } catch (e: any) { setError(e.message); }
  }
  const setPkgStatus = (r: Row, s: string) => act(() => pkgApi(`/api/admin/packages/${r.id}/status`, { method: "POST", body: { status: s } }), `${r.title}: ${s.toLowerCase()}`);
  const duplicate = (r: Row) => act(() => pkgApi(`/api/admin/packages/${r.id}/duplicate`, { method: "POST" }), `Copied ${r.title}`);
  const remove = (r: Row) => { if (confirm(`Delete "${r.title}"? Packages with bookings are archived instead.`)) void act(() => pkgApi(`/api/admin/packages/${r.id}`, { method: "DELETE" }), "Deleted"); };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={ui.h1}>Tour packages</h1>
          <p style={ui.sub}>Holiday packages sold on tripcod.com/holidays, the agency portal and the partner Packages API.</p>
        </div>
        <Link href="/packages/new" style={{ ...ui.btn, background: "#FFB005", color: "#1e293b", textDecoration: "none" }}>+ New package</Link>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); void load(); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input style={{ ...ui.input, flex: "1 1 220px" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or destination" />
        {["", "DRAFT", "PUBLISHED", "ARCHIVED"].map((s) => (
          <button key={s} type="button" style={ui.chip(status === s)} onClick={() => { setStatus(s); void load(q, s); }}>{s ? s.charAt(0) + s.slice(1).toLowerCase() : "All"}</button>
        ))}
        <button type="submit" style={ui.btn}>Search</button>
      </form>

      <Notice error={error} ok={ok} />

      <div style={ui.card}>
        {loading ? <p style={ui.muted}>Loading…</p> : !rows.length ? <p style={ui.muted}>No packages yet. Create your first one.</p> : (
          <div style={tableWrap}>
            <table style={{ ...table, minWidth: 1000 }}>
              <thead><tr>{["", "Package", "Type", "Status", "From", "Departures", "Seats sold", "Revenue", "Views", "Visible on", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td style={ui.td}>
                      {r.heroImage
                        ? <img src={r.heroImage} alt="" style={{ width: 64, height: 44, objectFit: "cover", borderRadius: 6, display: "block" }} />
                        : <div style={{ width: 64, height: 44, borderRadius: 6, background: "#0f172a", border: "1px dashed #334155" }} />}
                    </td>
                    <td style={ui.td}>
                      <Link href={`/packages/${r.id}`} style={{ color: "#f1f5f9", fontWeight: 700, textDecoration: "none" }}>{r.featured ? "★ " : ""}{r.title}</Link>
                      <div style={ui.muted}>{r.nights}N/{r.days}D · {r.destinations.join(", ") || "—"} · {r.category.toLowerCase().replace(/_/g, " ")}</div>
                    </td>
                    <td style={ui.td}>{TYPE_LABEL[r.type] ?? r.type}</td>
                    <td style={ui.td}><Badge value={r.status} /></td>
                    <td style={ui.td}>{r.fromPrice !== null ? fmtMoney(r.fromPrice, r.baseCurrency) : "—"}</td>
                    <td style={ui.td}>{r.type === "FIXED_DEPARTURE" ? `${r.departures.upcoming} upcoming` : "—"}</td>
                    <td style={ui.td}>{r.type === "FIXED_DEPARTURE" ? `${r.departures.seatsSold} / ${r.departures.seatsTotal}` : "—"}</td>
                    <td style={ui.td}>{r.sales.length ? r.sales.map((s) => <div key={s.currency}>{fmtMoney(s.revenue, s.currency)} <span style={ui.muted}>({s.bookings})</span></div>) : "—"}</td>
                    <td style={ui.td}>{r.viewCount}</td>
                    <td style={ui.td}>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {r.b2cVisible && <Badge value="OPEN" text="Web" />}
                        {r.b2bVisible && <Badge value="QUOTED" text="Agents" />}
                        {r.apiVisible && <Badge value="PENDING" text="API" />}
                      </div>
                    </td>
                    <td style={{ ...ui.td, whiteSpace: "nowrap" }}>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        <Link href={`/packages/${r.id}`} style={{ ...ui.ghost, ...small, textDecoration: "none" }}>Edit</Link>
                        {r.status !== "PUBLISHED"
                          ? <button style={{ ...ui.btn, ...small }} onClick={() => setPkgStatus(r, "PUBLISHED")}>Publish</button>
                          : <button style={{ ...ui.ghost, ...small }} onClick={() => setPkgStatus(r, "DRAFT")}>Unpublish</button>}
                        {r.status !== "ARCHIVED" && <button style={{ ...ui.ghost, ...small }} onClick={() => setPkgStatus(r, "ARCHIVED")}>Archive</button>}
                        <button style={{ ...ui.ghost, ...small }} onClick={() => duplicate(r)}>Duplicate</button>
                        <button style={{ ...danger, ...small }} onClick={() => remove(r)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
