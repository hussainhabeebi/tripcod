"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import EnquiryForm from "./EnquiryForm";
import LangSwitcher from "./LangSwitcher";
import { PickedForYou } from "./Recommendations";
import {
  HolidayApiError, destinationSlug, formatDate, formatMoney, holidayApi, imageUrl, isLang, readPackageCurrency, sessionId, titleCase, withLang,
  type PackageCurrency, type PackageSummary, type SearchResponse,
} from "./lib";

interface AiFilters { budget?: number; budgetIsTotal?: boolean; month?: string; nights?: number; destination?: string; category?: string; adults?: number; children?: number; keywords?: string[] }
interface AiSearchResponse { query: string; filters: AiFilters; ai: boolean; items: (PackageSummary & { score?: number; why?: string })[] }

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
  const lang = isLang(params.get("lang")) ? params.get("lang")! : "en";
  const aiQuery = params.get("ai") ?? "";
  const [dream, setDream] = useState(aiQuery);
  const [aiResult, setAiResult] = useState<AiSearchResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiNote, setAiNote] = useState("");

  useEffect(() => {
    setCurrency(readPackageCurrency());
    const onChange = () => setCurrency(readPackageCurrency());
    window.addEventListener("tripcod:currency", onChange);
    return () => window.removeEventListener("tripcod:currency", onChange);
  }, []);

  // "Describe your dream trip": Cloudflare AI search; falls back to normal search.
  useEffect(() => {
    if (!aiQuery) { setAiResult(null); setAiNote(""); return; }
    let cancelled = false;
    setAiLoading(true); setAiNote("");
    holidayApi<AiSearchResponse>("/ai/search", { method: "POST", body: JSON.stringify({ query: aiQuery, currency, lang, sessionId: sessionId() }) })
      .then((r) => { if (!cancelled) { setAiResult(r); if (!r.ai) setAiNote("Showing the closest matches by keyword."); } })
      .catch((e) => {
        if (cancelled) return;
        setAiResult(null);
        setAiNote(e instanceof HolidayApiError && e.status === 429 ? "Smart search is busy right now. Showing regular results." : "Smart search is not available right now. Showing regular results.");
        const p = new URLSearchParams(params.toString()); p.delete("ai"); p.set("q", aiQuery.slice(0, 80));
        router.replace(`${pathname}?${p}`, { scroll: false });
      })
      .finally(() => { if (!cancelled) setAiLoading(false); });
    return () => { cancelled = true; };
  }, [aiQuery, currency, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  // Turn the AI's reading of the request into normal filters (minus the one removed).
  function dropAiFilter(key: keyof AiFilters | "all") {
    const f = aiResult?.filters ?? {};
    const p = new URLSearchParams(params.toString());
    p.delete("ai"); p.delete("page");
    if (key !== "all") {
      if (f.destination && key !== "destination") p.set("destination", f.destination);
      if (f.category && key !== "category") p.set("category", f.category);
      if (f.month && key !== "month") p.set("month", f.month);
      if (f.nights && key !== "nights") p.set("duration", f.nights <= 4 ? "short" : f.nights <= 7 ? "week" : "long");
      if (f.budget && !f.budgetIsTotal && key !== "budget") p.set("budget", `0-${Math.round(f.budget)}`);
    }
    setDream("");
    router.replace(`${pathname}${p.toString() ? `?${p}` : ""}`, { scroll: false });
  }

  const query = params.toString();
  useEffect(() => {
    const p = new URLSearchParams(query);
    const api = new URLSearchParams({ currency, pageSize: "48" });
    for (const k of ["q", "category", "destination", "month", "sort", "page", "lang"]) { const v = p.get(k); if (v) api.set(k, v); }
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
  const aiChips: { key: keyof AiFilters; label: string }[] = [];
  if (aiResult) {
    const f = aiResult.filters;
    if (f.destination) aiChips.push({ key: "destination", label: f.destination });
    if (f.category) aiChips.push({ key: "category", label: titleCase(f.category) });
    if (f.month) aiChips.push({ key: "month", label: months.find((m) => m.id === f.month)?.label ?? f.month });
    if (f.nights) aiChips.push({ key: "nights", label: `${f.nights} nights` });
    if (f.budget) aiChips.push({ key: "budget", label: `${f.budgetIsTotal ? "Total" : "Per person"} up to ${formatMoney(f.budget, currency, true)}` });
    if (f.adults || f.children) aiChips.push({ key: "adults", label: `${f.adults ?? 0} adult${f.adults === 1 ? "" : "s"}${f.children ? `, ${f.children} child${f.children === 1 ? "" : "ren"}` : ""}` });
  }
  const activeCount = ["q", "category", "destination", "month", "duration", "budget"].filter((k) => params.get(k)).length;

  return (
    <div className="home-shell hol-shell">
      <form className="hol-dream" role="search" aria-label="Describe your dream trip" onSubmit={(e) => {
        e.preventDefault();
        const q = dream.trim();
        if (q.length < 2) return;
        const p = new URLSearchParams(lang !== "en" ? { lang } : {}); p.set("ai", q.slice(0, 500));
        router.replace(`${pathname}?${p}`, { scroll: false });
      }}>
        <label htmlFor="hol-dream-q"><span className="hol-dream-kicker">✨ Smart search</span> Describe your dream trip</label>
        <div className="hol-dream-row">
          <textarea id="hol-dream-q" rows={2} value={dream} maxLength={500} onChange={(e) => setDream(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            placeholder="e.g. A relaxed beach holiday in March for 2 adults and a 6-year-old, under ₹2 lakh, not too far from Kochi" />
          <button className="tc-btn tc-btn-amber" type="submit" disabled={aiLoading || dream.trim().length < 2}>{aiLoading ? "Searching…" : "Find trips"}</button>
        </div>
        <div className="hol-dream-foot">
          <small>Powered by Cloudflare AI. Results are suggestions; prices are confirmed when you book.</small>
          <a className="hol-link-btn" href={withLang("/holidays/plan", lang)}>Build my trip →</a>
          <LangSwitcher />
        </div>
      </form>

      {aiNote && <div className="hol-note" role="status">{aiNote}</div>}

      {aiQuery && (aiLoading || aiResult) ? (
        <section className="hol-ai-results" aria-labelledby="hol-ai-title" aria-busy={aiLoading}>
          <div className="hol-results-head">
            <h2 id="hol-ai-title">{aiLoading ? "Finding trips that match…" : `${aiResult?.items.length ?? 0} trips for “${aiQuery}”`}</h2>
            <button type="button" className="hol-link-btn" onClick={() => dropAiFilter("all")}>Show all holidays</button>
          </div>
          {aiChips.length > 0 && (
            <div className="hol-chips" role="group" aria-label="What we understood. Remove one to refine with filters">
              {aiChips.map((c) => (
                <button key={c.key} type="button" className="hol-chip is-on" onClick={() => dropAiFilter(c.key)} aria-label={`Remove ${c.label}`}>
                  {c.label} <span aria-hidden="true" className="hol-chip-x">×</span>
                </button>
              ))}
            </div>
          )}
          {aiLoading ? (
            <div className="hol-grid">{Array.from({ length: 3 }, (_, i) => <div key={i} className="hol-card hol-skeleton" aria-hidden="true" />)}</div>
          ) : aiResult && aiResult.items.length > 0 ? (
            <div className="hol-grid">{aiResult.items.map((p) => <PackageCard key={p.id} pkg={p} why={p.why} lang={lang} />)}</div>
          ) : (
            <div className="hol-empty"><h2>No ready-made trip matches yet</h2><p>Send us the details below and our team will build it for you, or try <a href={withLang("/holidays/plan", lang)}>Build my trip</a>.</p></div>
          )}
        </section>
      ) : null}

      {!aiQuery && <PickedForYou lang={lang} />}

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
          {data.items.map((p) => <PackageCard key={p.id} pkg={p} lang={lang} />)}
        </div>
      ) : !loading && !error ? (
        <div className="hol-empty">
          <h2>No holidays match those filters</h2>
          <p>Try another month or destination, or tell us what you have in mind and we will plan it for you.</p>
        </div>
      ) : null}

      {facets.destinations.length > 0 && (
        <nav className="hol-dest-links" aria-label="Holidays by destination">
          <h2>Holidays by destination</h2>
          <ul>{facets.destinations.slice(0, 24).map((d) => <li key={d}><a href={withLang(`/holidays/destination/${destinationSlug(d)}`, lang)}>{d} holidays</a></li>)}</ul>
        </nav>
      )}

      <section className="hol-enquiry-band" id="enquire" aria-labelledby="hol-enquiry-title">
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

function PackageCard({ pkg, why, lang }: { pkg: PackageSummary; why?: string; lang?: string }) {
  const when = pkg.type === "CUSTOM_QUOTE" ? "Dates on request"
    : pkg.type === "FLEXIBLE" ? "Flexible dates"
      : pkg.nextDeparture ? `Next departure ${formatDate(pkg.nextDeparture, { day: "numeric", month: "short" })}` : "";
  return (
    <a href={withLang(`/holidays/${pkg.slug}`, lang)} className="hol-card">
      <div className="hol-card-media">
        {pkg.heroImage
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={imageUrl(pkg.heroImage, 640)} alt={`${pkg.title}${pkg.destinations.length ? `, ${pkg.destinations.join(", ")}` : ""}`} width={640} height={400} loading="lazy" decoding="async" style={{ viewTransitionName: `hol-img-${pkg.id}` } as React.CSSProperties} />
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
        {why && <p className="hol-why">{why}</p>}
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
