"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, Notice, fmtDate, fmtMoney, label, pkgApi, table, tableWrap } from "../../../lib/packages";

interface Report {
  range: { from: string; to: string };
  byPackage: { packageId: string; title: string; currency: string; bookings: number; travellers: number; sales: number; collected: number; abandoned: number; views: number; conversionPercent: number | null }[];
  byChannel: { channel: string; currency: string; bookings: number; sales: number }[];
  byStatus: { status: string; n: number }[];
  enquiries: { status: string; n: number }[];
  occupancy: { departureId: string; packageTitle: string; startDate: string; status: string; seatsTotal: number; seatsSold: number; seatsHeld: number; occupancyPercent: number }[];
  outstandingBalances: { currency: string; amount: number; n: number }[];
}
const CHANNEL_LABEL: Record<string, string> = { B2C_WEB: "Website", B2B_PORTAL: "Agency portal", PARTNER_API: "Partner API", OFFLINE: "Offline" };
const iso = (d: Date) => d.toISOString().slice(0, 10);

interface MarginRow { key: string; label: string; currency: string; bookings: number; travellers: number; sales: number; tax: number; tcs: number; commission: number; cost: number; margin: number | null; marginPercent: number | null }
interface Funnel {
  steps: { views: number; quotes: number; bookStarts: number; booked: number; enquiries: number };
  conversion: { viewToQuote: number | null; quoteToStart: number | null; startToBooked: number | null; viewToBooked: number | null };
  byAffiliate: { code: string; views: number; quotes: number; bookStarts: number; booked: number; conversion: number | null }[];
  margin: { byPackage: MarginRow[]; byDeparture: MarginRow[] };
  note?: string;
}
const pct = (v: number | null) => (v === null ? "—" : `${v}%`);

export default function PackageReportsPage() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 86_400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [funnel, setFunnel] = useState<Funnel | null>(null);

  async function load() {
    setLoading(true); setError("");
    try {
      const [rep, fun] = await Promise.all([
        pkgApi<Report>(`/api/admin/package-reports?from=${from}&to=${to}`),
        pkgApi<Funnel>(`/api/admin/package-ops/funnel?from=${from}&to=${to}`).catch(() => null),
      ]);
      setR(rep); setFunnel(fun);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = (r?.byChannel ?? []).reduce<Record<string, { bookings: number; sales: number }>>((acc, x) => {
    acc[x.currency] = { bookings: (acc[x.currency]?.bookings ?? 0) + x.bookings, sales: (acc[x.currency]?.sales ?? 0) + x.sales }; return acc;
  }, {});

  return (
    <div>
      <h1 style={ui.h1}>Package reports</h1>
      <p style={ui.sub}>Sales, conversion and seat occupancy for tour packages. Bookings are counted by the date they were made.</p>
      <form onSubmit={(e) => { e.preventDefault(); void load(); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <label style={ui.label}>From<input type="date" style={ui.input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label style={ui.label}>To<input type="date" style={ui.input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="submit" style={ui.btn}>Update</button>
      </form>
      <Notice error={error} />
      {loading && <p style={ui.muted}>Loading…</p>}
      {r && !loading && <>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12, marginBottom: 16 }}>
          {Object.entries(totals).map(([cur, t]) => (
            <div key={cur} style={{ ...ui.card, marginBottom: 0 }}><div style={ui.muted}>Confirmed sales ({cur})</div><div style={{ color: "#f1f5f9", fontSize: 22, fontWeight: 800 }}>{fmtMoney(t.sales, cur)}</div><div style={ui.muted}>{t.bookings} bookings</div></div>
          ))}
          {r.outstandingBalances.map((o) => (
            <div key={o.currency} style={{ ...ui.card, marginBottom: 0 }}><div style={ui.muted}>Balances outstanding ({o.currency})</div><div style={{ color: "#fbbf24", fontSize: 22, fontWeight: 800 }}>{fmtMoney(o.amount, o.currency)}</div><div style={ui.muted}>{o.n} bookings on deposit</div></div>
          ))}
          <div style={{ ...ui.card, marginBottom: 0 }}><div style={ui.muted}>Enquiries</div><div style={{ color: "#f1f5f9", fontSize: 22, fontWeight: 800 }}>{r.enquiries.reduce((s, e) => s + e.n, 0)}</div>
            <div style={ui.muted}>{r.enquiries.map((e) => `${label(e.status)} ${e.n}`).join(" · ") || "none"}</div></div>
        </div>

        <div style={ui.card}>
          <h2 style={ui.h2}>By package</h2>
          <div style={tableWrap}><table style={{ ...table, minWidth: 820 }}>
            <thead><tr>{["Package", "Bookings", "Travellers", "Sales", "Collected", "Abandoned holds", "Views (all time)", "Conversion"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{r.byPackage.length ? r.byPackage.map((p) => (
              <tr key={p.packageId + p.currency}>
                <td style={ui.td}>{p.title} <span style={ui.muted}>{p.currency}</span></td><td style={ui.td}>{p.bookings}</td><td style={ui.td}>{p.travellers}</td>
                <td style={ui.td}>{fmtMoney(p.sales, p.currency)}</td><td style={ui.td}>{fmtMoney(p.collected, p.currency)}</td><td style={ui.td}>{p.abandoned}</td>
                <td style={ui.td}>{p.views}</td><td style={ui.td}>{p.conversionPercent !== null ? `${p.conversionPercent}%` : "—"}</td>
              </tr>
            )) : <tr><td style={ui.td} colSpan={8}><span style={ui.muted}>No bookings in this period.</span></td></tr>}</tbody>
          </table></div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
          <div style={ui.card}>
            <h2 style={ui.h2}>By channel</h2>
            <div style={tableWrap}><table style={{ ...table, minWidth: 300 }}>
              <thead><tr>{["Channel", "Bookings", "Sales"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>{r.byChannel.map((c) => <tr key={c.channel + c.currency}><td style={ui.td}>{CHANNEL_LABEL[c.channel] ?? c.channel}</td><td style={ui.td}>{c.bookings}</td><td style={ui.td}>{fmtMoney(c.sales, c.currency)}</td></tr>)}</tbody>
            </table></div>
          </div>
          <div style={ui.card}>
            <h2 style={ui.h2}>Bookings by status</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {r.byStatus.map((s) => <div key={s.status} style={{ display: "flex", justifyContent: "space-between" }}><Badge value={s.status} /><span style={ui.text}>{s.n}</span></div>)}
              {!r.byStatus.length && <span style={ui.muted}>None</span>}
            </div>
          </div>
        </div>

        {funnel && <>
          <div style={ui.card}>
            <h2 style={ui.h2}>Funnel</h2>
            <p style={ui.muted}>Website visits through to confirmed bookings (sessions counted without personal data).</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "stretch", marginTop: 10 }}>
              {([
                ["Package views", funnel.steps.views, null], ["Quotes", funnel.steps.quotes, funnel.conversion.viewToQuote],
                ["Started booking", funnel.steps.bookStarts, funnel.conversion.quoteToStart], ["Booked", funnel.steps.booked, funnel.conversion.startToBooked],
              ] as [string, number, number | null][]).map(([name, n, c], i) => (
                <div key={name} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {i > 0 && <span style={{ color: "#64748b", fontSize: 12 }}>→ {pct(c)}</span>}
                  <div style={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10, padding: "10px 14px", minWidth: 120 }}>
                    <div style={ui.muted}>{name}</div><div style={{ color: "#f1f5f9", fontSize: 20, fontWeight: 800 }}>{n}</div>
                  </div>
                </div>
              ))}
              <div style={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10, padding: "10px 14px", minWidth: 120 }}>
                <div style={ui.muted}>Overall conversion</div><div style={{ color: "#FFB005", fontSize: 20, fontWeight: 800 }}>{pct(funnel.conversion.viewToBooked)}</div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10, padding: "10px 14px", minWidth: 120 }}>
                <div style={ui.muted}>Enquiries</div><div style={{ color: "#f1f5f9", fontSize: 20, fontWeight: 800 }}>{funnel.steps.enquiries}</div>
              </div>
            </div>
            {funnel.byAffiliate.length > 0 && <>
              <h2 style={{ ...ui.h2, marginTop: 16 }}>By affiliate</h2>
              <div style={tableWrap}><table style={{ ...table, minWidth: 520 }}>
                <thead><tr>{["Affiliate", "Views", "Quotes", "Started", "Booked", "Conversion"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                <tbody>{funnel.byAffiliate.map((a) => <tr key={a.code}><td style={ui.td}>{a.code}</td><td style={ui.td}>{a.views}</td><td style={ui.td}>{a.quotes}</td><td style={ui.td}>{a.bookStarts}</td><td style={ui.td}>{a.booked}</td><td style={ui.td}>{pct(a.conversion)}</td></tr>)}</tbody>
              </table></div>
            </>}
          </div>

          {(["byPackage", "byDeparture"] as const).map((k) => (
            <div key={k} style={ui.card}>
              <h2 style={ui.h2}>Margin by {k === "byPackage" ? "package" : "departure"}</h2>
              <div style={tableWrap}><table style={{ ...table, minWidth: 900 }}>
                <thead><tr>{[k === "byPackage" ? "Package" : "Departure", "Bookings", "Travellers", "Sales", "Tax", "TCS", "Agent comm.", "Supplier cost", "Margin", "Margin %"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                <tbody>{funnel.margin[k].length ? funnel.margin[k].map((m) => (
                  <tr key={m.key + m.currency}>
                    <td style={ui.td}>{m.label} <span style={ui.muted}>{m.currency}</span></td><td style={ui.td}>{m.bookings}</td><td style={ui.td}>{m.travellers}</td>
                    <td style={ui.td}>{fmtMoney(m.sales, m.currency)}</td><td style={ui.td}>{fmtMoney(m.tax, m.currency)}</td><td style={ui.td}>{fmtMoney(m.tcs, m.currency)}</td>
                    <td style={ui.td}>{fmtMoney(m.commission, m.currency)}</td><td style={ui.td}>{m.cost ? fmtMoney(m.cost, m.currency) : "—"}</td>
                    <td style={{ ...ui.td, fontWeight: 700, color: m.margin === null ? "#64748b" : m.margin >= 0 ? "#4ade80" : "#f87171" }}>{m.margin === null ? "—" : fmtMoney(m.margin, m.currency)}</td>
                    <td style={ui.td}>{pct(m.marginPercent)}</td>
                  </tr>
                )) : <tr><td style={ui.td} colSpan={10}><span style={ui.muted}>No confirmed bookings in this period.</span></td></tr>}</tbody>
              </table></div>
              {k === "byDeparture" && funnel.note && <p style={{ ...ui.muted, marginTop: 8 }}>{funnel.note}</p>}
            </div>
          ))}
        </>}

        <div style={ui.card}>
          <h2 style={ui.h2}>Upcoming departures (next 120 days)</h2>
          <div style={tableWrap}><table style={{ ...table, minWidth: 720 }}>
            <thead><tr>{["Date", "Package", "Status", "Sold / seats", "Held", "Occupancy"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{r.occupancy.length ? r.occupancy.map((o) => (
              <tr key={o.departureId}>
                <td style={ui.td}>{fmtDate(o.startDate)}</td><td style={ui.td}>{o.packageTitle}</td><td style={ui.td}><Badge value={o.status} /></td>
                <td style={ui.td}>{o.seatsSold} / {o.seatsTotal}</td><td style={ui.td}>{o.seatsHeld}</td>
                <td style={{ ...ui.td, minWidth: 180 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ flex: 1, height: 8, background: "#0f172a", borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ width: `${Math.min(100, o.occupancyPercent)}%`, height: "100%", background: o.occupancyPercent >= 80 ? "#4ade80" : o.occupancyPercent >= 40 ? "#FFB005" : "#f87171" }} />
                    </div>
                    <span style={{ ...ui.text, width: 44, textAlign: "right" }}>{o.occupancyPercent}%</span>
                  </div>
                </td>
              </tr>
            )) : <tr><td style={ui.td} colSpan={6}><span style={ui.muted}>No departures in the next 120 days.</span></td></tr>}</tbody>
          </table></div>
        </div>
      </>}
    </div>
  );
}
