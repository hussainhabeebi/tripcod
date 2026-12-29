"use client";

import { FormEvent, useEffect, useState } from "react";
import { api, money } from "../../../lib/api";
import { fmtDay, title, TYPE_LABEL, type PackageSummary } from "../../../lib/packages";
import { useMe } from "../Shell";

interface Result { total: number; items: PackageSummary[]; facets: { categories: string[]; destinations: string[] } }

const CURRENCIES = ["INR", "AED", "USD"];

function nextMonths(n = 12) {
  const out: { value: string; label: string }[] = [];
  const d = new Date(); d.setDate(1);
  for (let i = 0; i < n; i++) {
    out.push({ value: d.toISOString().slice(0, 7), label: d.toLocaleDateString("en-IN", { month: "long", year: "numeric" }) });
    d.setMonth(d.getMonth() + 1);
  }
  return out;
}

export default function PackagesPage() {
  const { me } = useMe();
  const [currency, setCurrency] = useState("");
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [category, setCategory] = useState("");
  const [destination, setDestination] = useState("");
  const [month, setMonth] = useState("");
  const [sort, setSort] = useState("recommended");
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { if (!currency && me) setCurrency(CURRENCIES.includes(me.agent.currency) ? me.agent.currency : "INR"); }, [me, currency]);

  useEffect(() => {
    if (!currency) return;
    const p = new URLSearchParams({ currency, sort, pageSize: "60" });
    if (applied) p.set("q", applied);
    if (category) p.set("category", category);
    if (destination) p.set("destination", destination);
    if (month) p.set("month", month);
    setData(null); setError("");
    api<Result>(`/api/agent/packages?${p}`).then(setData).catch((e) => setError(e.message));
  }, [currency, applied, category, destination, month, sort]);

  function search(e: FormEvent) { e.preventDefault(); setApplied(q.trim()); }

  return (
    <div>
      <div className="page-head">
        <div><h1>Holiday packages</h1><p>Book ready-made holidays at net price. Your commission is taken off the selling price; pay from your wallet or send the customer a payment link.</p></div>
        <a className="btn" href="/packages/bookings">My package bookings</a>
      </div>

      <form className="card" onSubmit={search} style={{ marginBottom: 14 }}>
        <div className="grid g4">
          <label className="f">Search<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Destination or package name" /></label>
          <label className="f">Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {(data?.facets.categories ?? []).map((c) => <option key={c} value={c}>{title(c)}</option>)}
            </select>
          </label>
          <label className="f">Destination
            <select value={destination} onChange={(e) => setDestination(e.target.value)}>
              <option value="">All destinations</option>
              {(data?.facets.destinations ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label className="f">Travel month
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">Any month</option>
              {nextMonths().map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </label>
        </div>
        <div className="row between" style={{ marginTop: 10 }}>
          <div className="row">
            <label className="f" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>Currency
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
            </label>
            <label className="f" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>Sort
              <select value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="recommended">Recommended</option><option value="price_asc">Price: low to high</option>
                <option value="price_desc">Price: high to low</option><option value="duration">Shortest first</option>
              </select>
            </label>
          </div>
          <button className="btn primary">Search</button>
        </div>
      </form>

      {error && <div className="banner bad">{error}</div>}
      <div className="card flush">
        {!data ? <p className="empty"><span className="spin" /> Loading…</p> : data.items.length === 0 ? <p className="empty">No packages match. Try another month or destination, or <a href="/requests/new?type=PACKAGE">ask our team for a custom holiday</a>.</p> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Package</th><th>Duration</th><th>Next departure</th><th className="num">Selling from</th><th className="num">Commission</th><th className="num">Net from</th><th></th></tr></thead>
            <tbody>{data.items.map((p) => (
              <tr key={p.id}>
                <td>
                  <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
                    {p.heroImage
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={p.heroImage} alt="" width={72} height={52} style={{ objectFit: "cover", borderRadius: 8, flexShrink: 0 }} />
                      : <span style={{ width: 72, height: 52, borderRadius: 8, background: "#f1f5f9", display: "grid", placeItems: "center", flexShrink: 0 }}>🏝️</span>}
                    <div>
                      <a href={`/packages/${p.slug}`}><b>{p.title}</b></a>
                      <div className="muted small">{p.destinations.join(" · ") || "—"}{p.departureCity ? ` · from ${p.departureCity}` : ""}</div>
                      <div className="chips" style={{ marginTop: 4 }}><span className="chip">{title(p.category)}</span><span className="chip">{TYPE_LABEL[p.type]}</span>{p.featured && <span className="chip">★ Featured</span>}</div>
                    </div>
                  </div>
                </td>
                <td>{p.nights}N / {p.days}D</td>
                <td className="small">{p.type === "FIXED_DEPARTURE" ? fmtDay(p.nextDeparture) : p.type === "FLEXIBLE" ? "Any date" : "On request"}</td>
                <td className="num">{p.fromPrice != null ? money(p.fromPrice, p.currency) : "—"}<div className="muted small">per person</div></td>
                <td className="num">{p.agentCommissionPercent ? `${p.agentCommissionPercent}%` : "—"}</td>
                <td className="num"><b>{p.netFromPrice != null ? money(p.netFromPrice, p.currency) : "—"}</b></td>
                <td><a className="btn sm primary" href={`/packages/${p.slug}`}>{p.type === "CUSTOM_QUOTE" ? "Enquire" : "Book"}</a></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {data && data.total > data.items.length && <p className="muted small">Showing {data.items.length} of {data.total}. Narrow your search to see more.</p>}
    </div>
  );
}
