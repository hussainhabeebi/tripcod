"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import EnquiryForm from "./EnquiryForm";
import {
  formatDate, formatMoney, holidayApi, readPackageCurrency, titleCase,
  type PackageCurrency, type PackageSummary, type SearchResponse,
} from "./lib";

const DURATIONS = [
  { id: "short", label: "Up to 4 nights", min: undefined, max: 4 },
  { id: "week", label: "5–7 nights", min: 5, max: 7 },
  { id: "long", label: "8+ nights", min: 8, max: undefined },
] as const;

// Budget per person, scaled to the currency.
const BUDGET_STEPS: Record<PackageCurrency, number[]> = {
  INR: [50000, 100000, 200000],
  AED: [2500, 5000, 10000],
  USD: [700, 1400, 2800],
};

function budgetOptions(cur: PackageCurrency) {
  const [a, b, c] = BUDGET_STEPS[cur];
  return [
    { id: `0-${a}`, label: `Under ${formatMoney(a, cur, true)}` },
    { id: `${a}-${b}`, label: `${formatMoney(a, cur, true)} – ${formatMoney(b, cur, true)}` },
    { id: `${b}-${c}`, label: `${formatMoney(b, cur, true)} – ${formatMoney(c, cur, true)}` },
    { id: `${c}-`, label: `${formatMoney(c, cur, true)}+` },
  ];
}

function nextMonths(n = 12) {
  const out: { id: string; label: string }[] = [];
  const d = new Date(); d.setUTCDate(1);
  for (let i = 0; i < n; i++) {
    const id = d.toISOString().slice(0, 7);
    out.push({ id, label: d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) });
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

const SORTS = [
  { id: "recommended", label: "Recommended" },
  { id: "price_asc", label: "Price: low to high" },
  { id: "price_desc", label: "Price: high to low" },
  { id: "duration", label: "Shortest first" },
];

export default function HolidaysBrowser() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [currency, setCurrency] = useState<PackageCurrency>("INR");
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [facets, setFacets] = useState<SearchResponse["facets"]>({ categories: [], destinations: [] });
  const [text, setText] = useState(params.get("q") ?? "");

  useEffect(() => {
    setCurrency(readPackageCurrency());
    const onChange = () => setCurrency(readPackageCurrency());
    window.addEventListener("tripcod:currency", onChange);
    return () => window.removeEventListener("tripcod:currency", onChange);
  }, []);

  const query = params.toString();
  useEffect(() => {
    const p = new URLSearchParams(query);
    const api = new URLSearchParams({ currency, pageSize: "48" });
    for (const k of ["q", "category", "destination", "month", "sort", "page"]) { const v = p.get(k); if (v) api.set(k, v); }
    const dur = DURATIONS.find((d) => d.id === p.get("duration"));
    if (dur?.min) api.set("minNights", String(dur.min));
    if (dur?.max) api.set("maxNights", String(dur.max));
    const budget = p.get("budget")?.match(/^(\d+)-(\d*)$/);
    if (budget) { if (Number(budget[1]) > 0) api.set("minPrice", budget[1]); if (budget[2]) api.set("maxPrice", budget[2]); }

    let cancelled = false;
    setLoading(true); setError("");
    holidayApi<SearchResponse>(`?${api}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        // Keep the full option lists from an unfiltered view so chips don't disappear.
        setFacets((f) => ({
          categories: [...new Set([...f.categories, ...d.facets.categories])].sort(),
          destinations: [...new Set([...f.destinations, ...d.facets.destinations])].sort(),
        }));
      })
      .catch((e: Error) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [query, currency]);

  function setParam(key: string, value: string | null) {
    const p = new URLSearchParams(params.toString());
    if (value) p.set(key, value); else p.delete(key);
    p.delete("page");
    router.replace(`${pathname}${p.toString() ? `?${p}` : ""}`, { scroll: false });
  }

  const months = useMemo(() => nextMonths(), []);
  const activeCount = ["q", "category", "destination", "month", "duration", "budget"].filter((k) => params.get(k)).length;

  return (
    <div className="home-shell hol-shell">
      <form className="hol-search" role="search" onSubmit={(e) => { e.preventDefault(); setParam("q", text.trim() || null); }}>
        <label className="sr-only" htmlFor="hol-q">Search holidays</label>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input id="hol-q" value={text} onChange={(e) => setText(e.target.value)} placeholder="Where would you like to go? e.g. Baku, Bali, Maldives" />
        <button className="tc-btn tc-btn-amber" type="submit">Search</button>
      </form>

      <div className="hol-filters" aria-label="Filters">
        {facets.categories.length > 0 && (
          <div className="hol-chips" role="group" aria-label="Trip type">
            <button type="button" className={`hol-chip${!params.get("category") ? " is-on" : ""}`} aria-pressed={!params.get("category")} onClick={() => setParam("category", null)}>All trips</button>
            {facets.categories.map((c) => (
              <button key={c} type="button" className={`hol-chip${params.get("category") === c ? " is-on" : ""}`} aria-pressed={params.get("category") === c}
                onClick={() => setParam("category", params.get("category") === c ? null : c)}>{titleCase(c)}</button>
            ))}
          </div>
        )}
        <div className="hol-selects">
          <label><span>Destination</span>
            <select value={params.get("destination") ?? ""} onChange={(e) => setParam("destination", e.target.value || null)}>
              <option value="">Anywhere</option>
              {[...new Set([...facets.destinations, ...(params.get("destination") ? [params.get("destination")!] : [])])].map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label><span>Month</span>
            <select value={params.get("month") ?? ""} onChange={(e) => setParam("month", e.target.value || null)}>
              <option value="">Any time</option>
              {months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <label><span>Duration</span>
            <select value={params.get("duration") ?? ""} onChange={(e) => setParam("duration", e.target.value || null)}>
              <option value="">Any length</option>
              {DURATIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </label>
          <label><span>Budget per person</span>
            <select value={params.get("budget") ?? ""} onChange={(e) => setParam("budget", e.target.value || null)}>
              <option value="">Any budget</option>
              {budgetOptions(currency).map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
          </label>
          <label><span>Sort by</span>
            <select value={params.get("sort") ?? "recommended"} onChange={(e) => setParam("sort", e.target.value === "recommended" ? null : e.target.value)}>
              {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className="hol-results-head" aria-live="polite">
        <p>{loading ? "Finding holidays…" : data ? `${data.total} ${data.total === 1 ? "holiday" : "holidays"} found` : ""}</p>
        {activeCount > 0 && <button type="button" className="hol-link-btn" onClick={() => { setText(""); router.replace(pathname, { scroll: false }); }}>Clear filters</button>}
      </div>

      {error && <div className="hol-alert" role="alert">{error}</div>}

      {loading && !data ? (
        <div className="hol-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="hol-card hol-skeleton" aria-hidden="true" />)}</div>
      ) : data && data.items.length > 0 ? (
        <div className={`hol-grid${loading ? " is-loading" : ""}`}>
          {data.items.map((p) => <PackageCard key={p.id} pkg={p} />)}
        </div>
      ) : !loading && !error ? (
        <div className="hol-empty">
          <h2>No holidays match those filters</h2>
          <p>Try another month or destination, or tell us what you have in mind and we will plan it for you.</p>
        </div>
      ) : null}

      <section className="hol-enquiry-band" aria-labelledby="hol-enquiry-title">
        <div>
          <div className="section-kicker">Tailor-made</div>
          <h2 id="hol-enquiry-title">Can&apos;t find the right trip?</h2>
          <p>Tell us where, when and who is travelling. Our holiday team will send a tailored itinerary and quote within one working day.</p>
        </div>
        <EnquiryForm />
      </section>
    </div>
  );
}

function PackageCard({ pkg }: { pkg: PackageSummary }) {
  const when = pkg.type === "CUSTOM_QUOTE" ? "Dates on request"
    : pkg.type === "FLEXIBLE" ? "Flexible dates"
      : pkg.nextDeparture ? `Next departure ${formatDate(pkg.nextDeparture, { day: "numeric", month: "short" })}` : "";
  return (
    <a href={`/holidays/${pkg.slug}`} className="hol-card">
      <div className="hol-card-media">
        {pkg.heroImage
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={pkg.heroImage} alt="" loading="lazy" decoding="async" style={{ viewTransitionName: `hol-img-${pkg.id}` } as React.CSSProperties} />
          : <div className="hol-card-placeholder" aria-hidden="true" />}
        <span className="hol-badge">{pkg.nights}N / {pkg.days}D</span>
        {pkg.featured && <span className="hol-badge hol-badge-amber">Featured</span>}
      </div>
      <div className="hol-card-body">
        <div className="hol-card-meta">
          <span>{titleCase(pkg.category)}</span>
          {pkg.rating && pkg.rating.count > 0 && <span className="hol-rating" aria-label={`Rated ${pkg.rating.avg} out of 5`}>★ {pkg.rating.avg.toFixed(1)} <small>({pkg.rating.count})</small></span>}
        </div>
        <h3>{pkg.title}</h3>
        {pkg.destinations.length > 0 && <p className="hol-card-dest">{pkg.destinations.join(" · ")}</p>}
        {pkg.highlights.length > 0 && <ul className="hol-card-highlights">{pkg.highlights.slice(0, 3).map((h) => <li key={h}>{h}</li>)}</ul>}
        <div className="hol-card-foot">
          <div>
            {pkg.type === "CUSTOM_QUOTE" || pkg.fromPrice == null
              ? <strong className="hol-price">Quote on request</strong>
              : <><small>from</small> <strong className="hol-price">{formatMoney(pkg.fromPrice, pkg.currency, true)}</strong> <small>per person</small></>}
          </div>
          {when && <span className="hol-card-when">{when}</span>}
        </div>
      </div>
    </a>
  );
}
