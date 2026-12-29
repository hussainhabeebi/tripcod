"use client";

import { useEffect, useState } from "react";
import Turnstile from "../Turnstile";
import { NATIONALITIES, formatDate, formatMoney, holidayApi, rememberViewed, trackConversion, trackEvent, type Departure } from "../lib";

/** Records the view (funnel, recently viewed, conversion pixels). Renders nothing. */
export function PackageTracker({ slug, id, title, price, currency }: { slug: string; id: string; title: string; price: number | null; currency: string }) {
  useEffect(() => {
    rememberViewed(slug);
    trackEvent("VIEW", slug);
    trackConversion("ViewContent", { id, name: title, value: price ?? undefined, currency });
  }, [slug, id, title, price, currency]);
  return null;
}

const REQUIREMENT_LABEL: Record<string, string> = {
  VISA_FREE: "No visa needed", VISA_ON_ARRIVAL: "Visa on arrival", E_VISA: "e-Visa before travel", VISA_REQUIRED: "Visa required before travel",
  CHECK: "Check with our team",
};

export function VisaCheck({ slug }: { slug: string }) {
  const [nat, setNat] = useState("");
  const [res, setRes] = useState<{ requirement: string; note: string | null; includedInPackage: boolean | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!nat) { setRes(null); return; }
    let live = true;
    setError("");
    holidayApi<{ requirement: string; note: string | null; includedInPackage: boolean | null }>(`/ops/visa/${encodeURIComponent(slug)}?nationality=${nat}`)
      .then((r) => { if (live) setRes(r); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : "Could not check"); });
    return () => { live = false; };
  }, [nat, slug]);
  return (
    <section className="hol-block hol-visa" aria-labelledby="visa">
      <h2 id="visa">Visa check</h2>
      <label className="hol-field"><span>Your passport</span>
        <select value={nat} onChange={(e) => setNat(e.target.value)}>
          <option value="">Choose your nationality</option>
          {NATIONALITIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
      </label>
      <div aria-live="polite">
        {res && (
          <div className={`hol-visa-result is-${res.requirement.toLowerCase()}`}>
            <strong>{REQUIREMENT_LABEL[res.requirement] ?? res.requirement}</strong>
            {res.includedInPackage && <span className="hol-tag">Visa included in this package</span>}
            {res.note && <p>{res.note}</p>}
          </div>
        )}
        {error && <div className="hol-alert" role="alert">{error}</div>}
      </div>
      <p className="hol-fine">Guidance only. Entry rules change, so our team confirms visa requirements before you travel.</p>
    </section>
  );
}

const DISPLAY = ["SAR", "QAR", "KWD", "OMR", "BHD", "EUR", "GBP", "USD", "AED", "INR"];
/** "About X in your currency" next to a price. Charges stay in the package currency. */
export function ApproxPrice({ amount, currency }: { amount: number | null; currency: string }) {
  const [rates, setRates] = useState<Record<string, number | null> | null>(null);
  const [to, setTo] = useState("");
  useEffect(() => {
    if (amount == null) return;
    holidayApi<{ rates: Record<string, number | null> }>(`/ops/fx?base=${currency}`).then((r) => setRates(r.rates)).catch(() => {});
    try { const saved = localStorage.getItem("tripcod_hol_display_cur"); if (saved) setTo(saved); } catch {}
  }, [amount, currency]);
  if (amount == null || !rates) return null;
  const options = DISPLAY.filter((c) => c !== currency && typeof rates[c] === "number" && rates[c]! > 0);
  if (!options.length) return null;
  const rate = to ? rates[to] : null;
  return (
    <div className="hol-approx">
      <label><span>Approx. in</span>
        <select value={to} onChange={(e) => { setTo(e.target.value); try { localStorage.setItem("tripcod_hol_display_cur", e.target.value); } catch {} }}>
          <option value="">Choose currency</option>
          {options.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      {rate ? <span aria-live="polite">≈ {formatMoney(Math.round(amount * rate * 100) / 100, to, true)} <small>approx., you pay in {currency}</small></span> : null}
    </div>
  );
}

export function WaitlistForm({ slug, departures }: { slug: string; departures: Departure[] }) {
  const soldOut = departures.filter((d) => d.availability === "SOLD_OUT");
  const [departureId, setDepartureId] = useState(soldOut[0]?.id ?? "");
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [token, setToken] = useState("");
  const [reset, setReset] = useState(0);
  if (!soldOut.length) return null;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending"); setErr("");
    try {
      const r = await holidayApi<{ message: string }>("/ops/waitlist", {
        method: "POST",
        body: JSON.stringify({
          slug, departureId, name: String(f.get("name") ?? "").trim(), email: String(f.get("email") ?? "").trim(),
          phone: String(f.get("phone") ?? "").trim() || undefined, pax: Math.max(1, Number(f.get("pax")) || 1),
          ...(token ? { turnstileToken: token } : {}),
        }),
      });
      setMsg(r.message); setState("done");
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : "Could not join the waitlist"); setState("idle"); setReset((n) => n + 1); }
  }
  if (state === "done") return <div className="hol-success" role="status"><strong>You&apos;re on the waitlist</strong><p>{msg}</p></div>;
  return (
    <details className="hol-waitlist">
      <summary>Date sold out? Join the waitlist</summary>
      <form className="hol-form" onSubmit={submit}>
        <label className="hol-field"><span>Departure</span>
          <select value={departureId} onChange={(e) => setDepartureId(e.target.value)}>
            {soldOut.map((d) => <option key={d.id} value={d.id}>{formatDate(d.startDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</option>)}
          </select>
        </label>
        <div className="hol-form-grid">
          <label><span>Name</span><input name="name" required minLength={2} maxLength={120} autoComplete="name" /></label>
          <label><span>Travellers</span><input name="pax" type="number" min={1} max={20} defaultValue={2} /></label>
          <label><span>Email</span><input name="email" type="email" required autoComplete="email" /></label>
          <label><span>Phone (optional)</span><input name="phone" type="tel" maxLength={24} autoComplete="tel" /></label>
        </div>
        <Turnstile onToken={setToken} action="waitlist" resetKey={reset} />
        {err && <div className="hol-alert" role="alert">{err}</div>}
        <button className="tc-btn tc-btn-dark hol-btn-block" disabled={state === "sending"}>{state === "sending" ? "Joining…" : "Notify me if seats open"}</button>
      </form>
    </details>
  );
}
