"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MiniCard } from "../Recommendations";
import {
  HolidayApiError, PACKAGE_CURRENCIES, formatDate, formatMoney, holidayApi, isLang, langDir, readPackageCurrency, withLang,
  type PackageCurrency, type PackageSummary, type Quote, type RoomSelection,
} from "../lib";

interface PlanOption {
  package: PackageSummary & { why?: string }; departureId: string | null; travelDate: string; returnDate: string; quote: Quote; why: string;
  flights: { included: boolean; origin: string | null; destination: string | null; month: string; searchUrl: string; note: string };
}
interface PlanResponse { options: PlanOption[]; rooms: RoomSelection[]; message: string | null }

const INTERESTS = ["Beaches", "Mountains & snow", "City breaks", "Culture & history", "Adventure", "Wildlife", "Shopping", "Food", "Theme parks", "Relaxing", "Honeymoon", "Pilgrimage"];

function nextMonths(n = 12) {
  const out: { id: string; label: string }[] = [];
  const d = new Date(); d.setUTCDate(1);
  for (let i = 0; i < n; i++) {
    out.push({ id: d.toISOString().slice(0, 7), label: d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) });
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

export default function PlanForm() {
  const params = useSearchParams();
  const lang = isLang(params.get("lang")) ? params.get("lang")! : "en";
  const [currency, setCurrency] = useState<PackageCurrency>("INR");
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [budget, setBudget] = useState("");
  const [from, setFrom] = useState("");
  const [when, setWhen] = useState<"month" | "date">("month");
  const [month, setMonth] = useState("");
  const [startDate, setStartDate] = useState("");
  const [nights, setNights] = useState("");
  const [interests, setInterests] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PlanResponse | null>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const months = nextMonths();

  useEffect(() => { setCurrency(readPackageCurrency()); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await holidayApi<PlanResponse>("/ai/plan", {
        method: "POST",
        body: JSON.stringify({
          adults, children, currency, lang,
          ...(Number(budget) > 0 ? { budget: Number(budget) } : {}),
          ...(from.trim() ? { from: from.trim() } : {}),
          ...(when === "month" && month ? { month } : {}),
          ...(when === "date" && startDate ? { startDate } : {}),
          ...(Number(nights) > 0 ? { nights: Number(nights) } : {}),
          ...(interests.length ? { interests } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });
      setResult(r);
      requestAnimationFrame(() => resultsRef.current?.focus());
    } catch (err) {
      setError(err instanceof HolidayApiError && err.status === 429 ? "You've planned a lot of trips just now. Please try again in a little while." : err instanceof Error ? err.message : "Could not plan your trip");
    } finally { setBusy(false); }
  }

  function bookHref(o: PlanOption) {
    const q = new URLSearchParams(o.departureId ? { departure: o.departureId } : { date: o.travelDate });
    q.set("rooms", JSON.stringify(o.quote.rooms));
    return withLang(`/holidays/${o.package.slug}/book?${q}`, lang);
  }

  return (
    <div dir={langDir(lang)}>
      <form className="hol-panel hol-plan-form" onSubmit={submit} aria-describedby="plan-note">
        <div className="hol-form-grid hol-plan-grid">
          <label><span>Adults</span><input type="number" min={1} max={30} value={adults} onChange={(e) => setAdults(Math.max(1, Number(e.target.value) || 1))} /></label>
          <label><span>Children (2–11)</span><input type="number" min={0} max={20} value={children} onChange={(e) => setChildren(Math.max(0, Number(e.target.value) || 0))} /></label>
          <label><span>Total budget (optional)</span>
            <div className="hol-input-group">
              <select aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value as PackageCurrency)}>{PACKAGE_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
              <input type="number" min={0} step="any" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="for the whole group" />
            </div>
          </label>
          <label><span>Travelling from</span><input value={from} maxLength={60} onChange={(e) => setFrom(e.target.value)} placeholder="e.g. Kochi, Dubai" autoComplete="address-level2" /></label>
          <fieldset className="hol-span-2 hol-when">
            <legend>When</legend>
            <div className="hol-chips" role="radiogroup" aria-label="Date type">
              <label className={`hol-chip${when === "month" ? " is-on" : ""}`}><input type="radio" className="sr-only" checked={when === "month"} onChange={() => setWhen("month")} />A month</label>
              <label className={`hol-chip${when === "date" ? " is-on" : ""}`}><input type="radio" className="sr-only" checked={when === "date"} onChange={() => setWhen("date")} />Exact date</label>
            </div>
            {when === "month"
              ? <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}><option value="">Any time</option>{months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
              : <input aria-label="Start date" type="date" min={new Date().toISOString().slice(0, 10)} value={startDate} onChange={(e) => setStartDate(e.target.value)} />}
          </fieldset>
          <label><span>Nights</span><input type="number" min={1} max={60} value={nights} onChange={(e) => setNights(e.target.value)} placeholder="Any" /></label>
          <fieldset className="hol-span-2">
            <legend>Interests</legend>
            <div className="hol-chips hol-chips-wrap">
              {INTERESTS.map((i) => {
                const on = interests.includes(i);
                return <button key={i} type="button" className={`hol-chip${on ? " is-on" : ""}`} aria-pressed={on} onClick={() => setInterests((x) => (on ? x.filter((y) => y !== i) : [...x, i].slice(0, 10)))}>{i}</button>;
              })}
            </div>
          </fieldset>
          <label className="hol-span-2"><span>Anything else? (optional)</span><textarea rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Vegetarian food, a slower pace for grandparents, a birthday surprise…" /></label>
        </div>
        {error && <div className="hol-alert" role="alert">{error}</div>}
        <button className="tc-btn tc-btn-amber hol-btn-block" disabled={busy}>{busy ? "Matching packages and checking live prices…" : "Build my trip"}</button>
        <p id="plan-note" className="hol-fine">Suggestions use Cloudflare AI to match your request to our packages. Every price shown is a live quote from our booking system.</p>
      </form>

      {busy && <div className="hol-grid" aria-hidden="true">{Array.from({ length: 3 }, (_, i) => <div key={i} className="hol-card hol-skeleton" />)}</div>}

      {result && (
        <section aria-labelledby="plan-results" className="hol-plan-results">
          <h2 id="plan-results" ref={resultsRef} tabIndex={-1}>{result.options.length ? `${result.options.length} trip${result.options.length === 1 ? "" : "s"} for you` : "No exact match yet"}</h2>
          {result.message && <div className="hol-note" role="status">{result.message} <a href={withLang("/holidays#enquire", lang)}>Send an enquiry →</a></div>}
          <div className="hol-plan-options">
            {result.options.map((o) => (
              <article key={o.package.id} className="hol-plan-option">
                <MiniCard pkg={o.package} lang={lang} />
                <div className="hol-plan-option-body">
                  {o.why && <p className="hol-why">{o.why}</p>}
                  <dl className="hol-kv">
                    <div><dt>Dates</dt><dd>{formatDate(o.travelDate)} – {formatDate(o.returnDate)}</dd></div>
                    <div><dt>Travellers</dt><dd>{o.quote.paxCount}{o.quote.travellerCounts.infants ? ` + ${o.quote.travellerCounts.infants} infant(s)` : ""} · {o.quote.rooms.length} room{o.quote.rooms.length === 1 ? "" : "s"}</dd></div>
                    <div><dt>Total price</dt><dd><strong>{formatMoney(o.quote.total, o.quote.currency)}</strong>{(o.quote.appliedRules?.length ?? 0) > 0 && <small> · {o.quote.appliedRules!.join(", ")}</small>}</dd></div>
                    <div><dt>Flights</dt><dd>{o.flights.note}{!o.flights.included && <> <a href={o.flights.searchUrl}>Search flights{o.flights.destination ? ` to ${o.flights.destination}` : ""} →</a></>}</dd></div>
                  </dl>
                  <a className="tc-btn tc-btn-amber hol-btn-block" href={bookHref(o)}>Book this</a>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
