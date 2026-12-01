"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Turnstile, { turnstileEnabled } from "../../Turnstile";
import {
  HolidayApiError, NATIONALITIES, ROOM_BEDS, ROOM_LABEL, accessTokenKey, addDaysIso, affiliateCode, availabilityLabel, defaultRoom, formatDate, formatMoney,
  holidayApi, roomProblem, trackConversion, trackEvent, withLang,
  type Booking, type PackageDetail, type Quote, type RoomSelection, type RoomType, type Traveller,
} from "../../lib";

type Step = "trip" | "extras" | "travellers" | "review";
interface Contact { name: string; email: string; phone: string }
interface Saved {
  departureId: string; travelDate: string; rooms: RoomSelection[]; addons: Record<string, number>;
  travellers: Traveller[]; contact: Contact; specialRequests: string; paymentPlan: "FULL" | "DEPOSIT"; step: Step;
  hotelTier?: string; promoCode?: string; nationality?: string; marketingOptIn?: boolean;
}

const STEP_LABEL: Record<Step, string> = { trip: "Dates & rooms", extras: "Extras", travellers: "Travellers", review: "Review & pay" };

function Counter({ label, hint, value, min, max, onChange }: { label: string; hint?: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="hol-counter">
      <div><span>{label}</span>{hint && <small>{hint}</small>}</div>
      <div className="hol-counter-ctl">
        <button type="button" onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={`Fewer ${label.toLowerCase()}`}>−</button>
        <output aria-live="polite">{value}</output>
        <button type="button" onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>+</button>
      </div>
    </div>
  );
}

export default function BookFlow({ pkg, initialDeparture, initialDate, initialRooms, lang }: { pkg: PackageDetail; initialDeparture: string | null; initialDate: string | null; initialRooms?: RoomSelection[] | null; lang?: string }) {
  const storageKey = `tripcod_hol_book_${pkg.slug}`;
  const fixed = pkg.type === "FIXED_DEPARTURE";
  const minDate = addDaysIso(pkg.booking.minAdvanceDays);
  const roomTypes = useMemo(() => (["TWIN", "SINGLE", "TRIPLE"] as RoomType[]).filter((t) => pkg.prices.some((p) => p.roomType === t)), [pkg.prices]);
  const addons = pkg.addons.filter((a) => a.price != null);
  const tiers = pkg.hotelTiers ?? [];
  const steps: Step[] = addons.length || tiers.length ? ["trip", "extras", "travellers", "review"] : ["trip", "travellers", "review"];

  const firstOpen = pkg.departures.find((d) => d.availability === "AVAILABLE" || d.availability === "FEW_LEFT");
  const [s, setS] = useState<Saved>(() => ({
    departureId: initialDeparture && pkg.departures.some((d) => d.id === initialDeparture) ? initialDeparture : firstOpen?.id ?? "",
    travelDate: initialDate && initialDate >= minDate ? initialDate : "",
    rooms: initialRooms?.length ? initialRooms : [defaultRoom(roomTypes[0] ?? "TWIN")], addons: {}, travellers: [],
    contact: { name: "", email: "", phone: "" }, specialRequests: "", paymentPlan: "FULL", step: "trip",
  }));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState("");
  const [paying, setPaying] = useState(false);
  const [promoInput, setPromoInput] = useState("");
  const [promoMsg, setPromoMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [consent, setConsent] = useState(false);
  const [token, setToken] = useState("");
  const [tsReset, setTsReset] = useState(0);
  const [payOptions, setPayOptions] = useState<{ nomod: boolean; stripe: boolean }>({ nomod: true, stripe: false });
  const [payMethod, setPayMethod] = useState<"NOMOD" | "STRIPE">("NOMOD");
  const quotedOnce = useRef(false);

  useEffect(() => {
    trackEvent("BOOK_START", pkg.slug);
    holidayApi<{ nomod: boolean; stripe: boolean }>("/ops/payment-options").then((o) => {
      setPayOptions(o);
      if (!o.nomod && o.stripe) setPayMethod("STRIPE");
    }).catch(() => {});
  }, [pkg.slug]);
  const restored = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Keep progress if the customer goes back from the payment page.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as Saved;
        setS((cur) => ({
          ...saved,
          departureId: initialDeparture && pkg.departures.some((d) => d.id === initialDeparture) ? initialDeparture : saved.departureId || cur.departureId,
          travelDate: initialDate || saved.travelDate,
          rooms: initialRooms?.length ? initialRooms : saved.rooms,
          step: saved.step === "review" ? "travellers" : saved.step,
        }));
      }
    } catch {}
    restored.current = true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (restored.current) { try { sessionStorage.setItem(storageKey, JSON.stringify(s)); } catch {} } }, [s, storageKey]);

  const update = (patch: Partial<Saved>) => setS((cur) => ({ ...cur, ...patch }));
  const counts = useMemo(() => ({
    adults: s.rooms.reduce((n, r) => n + r.adults, 0),
    children: s.rooms.reduce((n, r) => n + r.childrenWithBed + r.childrenNoBed, 0),
    infants: s.rooms.reduce((n, r) => n + r.infants, 0),
  }), [s.rooms]);
  const pax = counts.adults + counts.children;

  // Traveller list follows the room selection.
  useEffect(() => {
    setS((cur) => {
      const want: Traveller["type"][] = [...Array(counts.adults).fill("ADULT"), ...Array(counts.children).fill("CHILD"), ...Array(counts.infants).fill("INFANT")];
      const pool = { ADULT: cur.travellers.filter((t) => t.type === "ADULT"), CHILD: cur.travellers.filter((t) => t.type === "CHILD"), INFANT: cur.travellers.filter((t) => t.type === "INFANT") };
      const next = want.map((type) => pool[type].shift() ?? { type, title: type === "ADULT" ? "MR" : "", firstName: "", lastName: "" });
      if (next.length === cur.travellers.length && next.every((t, i) => t === cur.travellers[i])) return cur;
      return { ...cur, travellers: next };
    });
  }, [counts.adults, counts.children, counts.infants]);

  function setRoom(i: number, patch: Partial<RoomSelection>) {
    update({ rooms: s.rooms.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  }
  function changeRoomType(i: number, roomType: RoomType) {
    const r = s.rooms[i];
    const adults = Math.min(Math.max(1, r.adults), ROOM_BEDS[roomType]);
    setRoom(i, { roomType, adults, childrenWithBed: ROOM_BEDS[roomType] - adults });
  }
  function setAdults(i: number, adults: number) {
    const r = s.rooms[i];
    setRoom(i, { adults, childrenWithBed: Math.max(0, ROOM_BEDS[r.roomType] - adults) });
  }

  const roomErrors = s.rooms.map(roomProblem);
  const tripProblem = fixed && !s.departureId ? "Choose a departure date."
    : !fixed && (!s.travelDate || s.travelDate < minDate) ? `Choose a travel date from ${formatDate(minDate)}.`
      : roomErrors.find(Boolean) ?? (pax < pkg.booking.minPax ? `This holiday needs at least ${pkg.booking.minPax} travellers.`
        : pax > pkg.booking.maxPax ? `At most ${pkg.booking.maxPax} travellers per booking. Send us an enquiry for larger groups.` : null);

  const quoteBody = (plan = s.paymentPlan, promo = s.promoCode) => ({
    currency: pkg.currency,
    ...(fixed ? { departureId: s.departureId } : { travelDate: s.travelDate }),
    rooms: s.rooms,
    addons: Object.entries(s.addons).filter(([, q]) => q > 0).map(([addonId, quantity]) => ({ addonId, quantity })),
    paymentPlan: plan,
    ...(s.hotelTier ? { hotelTier: s.hotelTier } : {}),
    ...(promo ? { promoCode: promo } : {}),
  });

  async function fetchQuote(plan = s.paymentPlan, promo = s.promoCode) {
    setQuoting(true); setError("");
    try {
      const q = await holidayApi<Quote>(`/${encodeURIComponent(pkg.slug)}/quote`, { method: "POST", body: JSON.stringify(quoteBody(plan, promo)) });
      setQuote(q);
      if (!quotedOnce.current) { quotedOnce.current = true; trackEvent("QUOTE", pkg.slug); }
      return q;
    } catch (e) {
      // A promo code that stopped working should not block the booking.
      if (e instanceof HolidayApiError && e.code === "PROMO_INVALID" && promo) {
        update({ promoCode: "" });
        setPromoMsg({ ok: false, text: e.message });
        return fetchQuote(plan, "");
      }
      setError(e instanceof Error ? e.message : "Could not price this selection");
      return null;
    } finally { setQuoting(false); }
  }

  async function applyPromo() {
    const code = promoInput.trim().toUpperCase();
    if (!code || !quote) return;
    setPromoMsg(null);
    try {
      const r = await holidayApi<{ valid: boolean; message: string }>("/ops/promo/check", {
        method: "POST", body: JSON.stringify({ code, slug: pkg.slug, currency: pkg.currency, pax, amount: quote.subtotal }),
      });
      if (!r.valid) { setPromoMsg({ ok: false, text: r.message }); return; }
      update({ promoCode: code });
      const q = await fetchQuote(s.paymentPlan, code);
      if (q?.promoCode) setPromoMsg({ ok: true, text: `${code} applied: you save ${formatMoney(q.discountAmount ?? 0, q.currency)}` });
    } catch (e) { setPromoMsg({ ok: false, text: e instanceof Error ? e.message : "Could not check that code" }); }
  }

  function go(step: Step) {
    update({ step });
    requestAnimationFrame(() => { headingRef.current?.focus(); window.scrollTo({ top: 0, behavior: "smooth" }); });
  }

  async function next() {
    const i = steps.indexOf(s.step);
    if (s.step === "trip") {
      if (tripProblem) { setError(tripProblem); return; }
      if (!(await fetchQuote("FULL"))) return;
      update({ paymentPlan: "FULL" });
    }
    if (s.step === "extras") { if (!(await fetchQuote())) return; }
    if (s.step === "travellers") {
      const missing = s.travellers.findIndex((t) => !t.firstName.trim() || !t.lastName.trim());
      if (missing >= 0) { setError(`Enter the first and last name of traveller ${missing + 1} as on their passport.`); return; }
      if (s.contact.name.trim().length < 2 || !/^\S+@\S+\.\S+$/.test(s.contact.email) || s.contact.phone.replace(/\D/g, "").length < 7) {
        setError("Enter the lead traveller's name, a valid email and phone number."); return;
      }
      if (!(await fetchQuote())) return;
    }
    setError("");
    go(steps[i + 1]);
  }

  async function choosePlan(plan: "FULL" | "DEPOSIT") {
    update({ paymentPlan: plan });
    await fetchQuote(plan);
  }

  async function pay() {
    if (!consent) { setError("Please accept the booking terms and privacy notice to continue."); return; }
    if (turnstileEnabled && !token) { setError("Please complete the security check."); return; }
    setPaying(true); setError("");
    trackConversion("InitiateCheckout", { id: pkg.id, name: pkg.title, value: quote?.dueNow, currency: quote?.currency });
    try {
      const res = await holidayApi<{ booking: Booking; accessToken: string; bookingUrl: string; payment: { paymentUrl: string } | null; paymentError: string | null }>(
        `/${encodeURIComponent(pkg.slug)}/book`,
        {
          method: "POST",
          body: JSON.stringify({
            ...quoteBody(),
            contact: { name: s.contact.name.trim(), email: s.contact.email.trim(), phone: s.contact.phone.trim() },
            travellers: s.travellers.map((t) => ({ type: t.type, ...(t.title ? { title: t.title } : {}), firstName: t.firstName.trim(), lastName: t.lastName.trim() })),
            ...(s.specialRequests.trim() ? { specialRequests: s.specialRequests.trim() } : {}),
            ...(s.nationality ? { nationality: s.nationality } : {}),
            ...(affiliateCode() ? { affiliateCode: affiliateCode() } : {}),
            marketingOptIn: Boolean(s.marketingOptIn), consent: true, paymentGateway: payMethod === "STRIPE" ? "STRIPE" : "NOMOD",
            ...(token ? { turnstileToken: token } : {}),
          }),
        },
      );
      try { localStorage.setItem(accessTokenKey(res.booking.reference), res.accessToken); sessionStorage.removeItem(storageKey); } catch {}
      const bookingPage = withLang(res.bookingUrl, lang);
      if (payMethod === "STRIPE") {
        try {
          const st = await holidayApi<{ paymentUrl: string }>(`/ops/bookings/${encodeURIComponent(res.booking.reference)}/pay-stripe`, { method: "POST", body: JSON.stringify({ t: res.accessToken }) });
          window.location.assign(st.paymentUrl);
        } catch { window.location.assign(bookingPage); }
        return;
      }
      window.location.assign(res.payment?.paymentUrl ?? bookingPage);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create your booking");
      setPaying(false);
      setTsReset((n) => n + 1);
    }
  }

  const departure = pkg.departures.find((d) => d.id === s.departureId);
  const stepIndex = steps.indexOf(s.step);
  const depositPossible = pkg.payment.allowDeposit && quote && Math.round((new Date(`${quote.travelDate}T00:00:00Z`).getTime() - Date.now()) / 86_400_000) > pkg.payment.balanceDueDays;

  return (
    <div className="hol-book">
      <ol className="hol-steps" aria-label="Booking progress">
        {steps.map((st, i) => (
          <li key={st} className={i < stepIndex ? "is-done" : i === stepIndex ? "is-current" : ""} aria-current={i === stepIndex ? "step" : undefined}>
            {i < stepIndex ? <button type="button" onClick={() => go(st)}><span>{i + 1}</span>{STEP_LABEL[st]}</button> : <span className="hol-step-inner"><span>{i + 1}</span>{STEP_LABEL[st]}</span>}
          </li>
        ))}
      </ol>

      <div className="hol-book-layout">
        <div className="hol-book-main">
          <h1 ref={headingRef} tabIndex={-1} className="hol-book-title">{STEP_LABEL[s.step]}</h1>

          {s.step === "trip" && (
            <>
              <section className="hol-panel" aria-labelledby="when">
                <h2 id="when">When</h2>
                {fixed ? (
                  <div className="hol-departure-grid" role="radiogroup" aria-label="Departure date">
                    {pkg.departures.map((d) => {
                      const disabled = d.availability === "SOLD_OUT" || d.availability === "CLOSED" || d.seatsLeft < pax;
                      return (
                        <label key={d.id} className={`hol-departure${s.departureId === d.id ? " is-on" : ""}${disabled ? " is-off" : ""}`}>
                          <input type="radio" name="dep" checked={s.departureId === d.id} disabled={disabled} onChange={() => update({ departureId: d.id })} />
                          <span className="hol-departure-date">{formatDate(d.startDate, { weekday: "short", day: "numeric", month: "short" })} – {formatDate(d.endDate)}</span>
                          <span className={`hol-seat hol-seat-${d.availability.toLowerCase()}`}>{d.seatsLeft < pax && d.availability !== "SOLD_OUT" && d.availability !== "CLOSED" ? `Only ${d.seatsLeft} seats` : availabilityLabel(d)}</span>
                          {d.priceAdjustmentPercent !== 0 && <span className="hol-departure-price">{d.priceAdjustmentPercent > 0 ? "+" : ""}{d.priceAdjustmentPercent}% season</span>}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <label className="hol-field">
                    <span>Travel date</span>
                    <input type="date" min={minDate} value={s.travelDate} onChange={(e) => update({ travelDate: e.target.value })} required />
                    <small className="hol-muted">{pkg.nights} nights, returning {s.travelDate ? formatDate(new Date(new Date(`${s.travelDate}T00:00:00Z`).getTime() + Math.max(pkg.days - 1, pkg.nights) * 86_400_000).toISOString().slice(0, 10)) : "—"}</small>
                  </label>
                )}
              </section>

              <section className="hol-panel" aria-labelledby="rooms">
                <h2 id="rooms">Rooms &amp; travellers</h2>
                {s.rooms.map((r, i) => (
                  <fieldset key={i} className="hol-room">
                    <legend>Room {i + 1}</legend>
                    <div className="hol-room-types" role="radiogroup" aria-label={`Room ${i + 1} type`}>
                      {roomTypes.map((t) => (
                        <label key={t} className={`hol-chip${r.roomType === t ? " is-on" : ""}`}>
                          <input type="radio" className="sr-only" name={`rt-${i}`} checked={r.roomType === t} onChange={() => changeRoomType(i, t)} />{ROOM_LABEL[t]}
                        </label>
                      ))}
                    </div>
                    <Counter label="Adults" hint="12+ years" value={r.adults} min={1} max={ROOM_BEDS[r.roomType]} onChange={(n) => setAdults(i, n)} />
                    {ROOM_BEDS[r.roomType] > 1 && <Counter label="Children with bed" hint="2–11 years, own bed" value={r.childrenWithBed} min={0} max={ROOM_BEDS[r.roomType] - 1}
                      onChange={(n) => setRoom(i, { childrenWithBed: n, adults: Math.max(1, ROOM_BEDS[r.roomType] - n) })} />}
                    <Counter label="Children without bed" hint="2–11 years, share a bed" value={r.childrenNoBed} min={0} max={2} onChange={(n) => setRoom(i, { childrenNoBed: n })} />
                    <Counter label="Infants" hint="Under 2 years" value={r.infants} min={0} max={2} onChange={(n) => setRoom(i, { infants: n })} />
                    {roomErrors[i] && <p className="hol-field-error" role="alert">{roomErrors[i]}</p>}
                    {s.rooms.length > 1 && <button type="button" className="hol-link-btn" onClick={() => update({ rooms: s.rooms.filter((_, j) => j !== i) })}>Remove room</button>}
                  </fieldset>
                ))}
                {s.rooms.length < 10 && <button type="button" className="tc-btn hol-btn-ghost" onClick={() => update({ rooms: [...s.rooms, defaultRoom(roomTypes[0] ?? "TWIN")] })}>+ Add another room</button>}
              </section>
            </>
          )}

          {s.step === "extras" && tiers.length > 0 && (
            <section className="hol-panel" aria-labelledby="hc">
              <h2 id="hc">Hotel category</h2>
              <div className="hol-plans" role="radiogroup" aria-label="Hotel category">
                <label className={`hol-plan${!s.hotelTier ? " is-on" : ""}`}>
                  <input type="radio" name="tier" checked={!s.hotelTier} onChange={() => update({ hotelTier: "" })} />
                  <strong>Standard</strong><span>Hotels as listed in the itinerary · included</span>
                </label>
                {tiers.map((t) => (
                  <label key={t.code} className={`hol-plan${s.hotelTier === t.code ? " is-on" : ""}`}>
                    <input type="radio" name="tier" checked={s.hotelTier === t.code} onChange={() => update({ hotelTier: t.code })} />
                    <strong>{t.name}</strong><span>{t.description ? `${t.description} · ` : ""}+{formatMoney(t.supplementPerPerson, pkg.currency)} per person × {pax}</span>
                  </label>
                ))}
              </div>
            </section>
          )}

          {s.step === "extras" && addons.length > 0 && (
            <section className="hol-panel" aria-labelledby="ex">
              <h2 id="ex">Make it yours</h2>
              <p className="hol-muted">Optional extras, priced for your group.</p>
              <div className="hol-addons">
                {addons.map((a) => {
                  const on = (s.addons[a.id] ?? 0) > 0;
                  return (
                    <div key={a.id} className={`hol-addon${on ? " is-on" : ""}`}>
                      <label>
                        <input type="checkbox" checked={on} onChange={(e) => update({ addons: { ...s.addons, [a.id]: e.target.checked ? 1 : 0 } })} />
                        <span><strong>{a.name}</strong>{a.description && <small>{a.description}</small>}</span>
                        <span className="hol-addon-price">{formatMoney(a.price, pkg.currency)}<small>{a.pricing === "PER_PERSON" ? ` × ${pax} travellers` : " per booking"}</small></span>
                      </label>
                      {on && a.pricing === "PER_BOOKING" && (
                        <Counter label="Quantity" value={s.addons[a.id]} min={1} max={20} onChange={(n) => update({ addons: { ...s.addons, [a.id]: n } })} />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {s.step === "travellers" && (
            <>
              <section className="hol-panel" aria-labelledby="tv">
                <h2 id="tv">Traveller names</h2>
                <p className="hol-muted">Enter names exactly as on each passport.</p>
                {s.travellers.map((t, i) => (
                  <fieldset key={i} className="hol-traveller">
                    <legend>Traveller {i + 1} · {t.type === "ADULT" ? "Adult" : t.type === "CHILD" ? "Child" : "Infant"}</legend>
                    <div className="hol-form-grid hol-form-grid-3">
                      <label><span>Title</span>
                        <select value={t.title ?? ""} onChange={(e) => update({ travellers: s.travellers.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })}>
                          {(t.type === "ADULT" ? ["MR", "MRS", "MS"] : ["", "MSTR", "MISS"]).map((o) => <option key={o} value={o}>{o ? o.charAt(0) + o.slice(1).toLowerCase() : "—"}</option>)}
                        </select>
                      </label>
                      <label><span>First name</span><input value={t.firstName} required maxLength={80} autoComplete={i === 0 ? "given-name" : "off"} onChange={(e) => update({ travellers: s.travellers.map((x, j) => (j === i ? { ...x, firstName: e.target.value } : x)) })} /></label>
                      <label><span>Last name</span><input value={t.lastName} required maxLength={80} autoComplete={i === 0 ? "family-name" : "off"} onChange={(e) => update({ travellers: s.travellers.map((x, j) => (j === i ? { ...x, lastName: e.target.value } : x)) })} /></label>
                    </div>
                  </fieldset>
                ))}
              </section>
              <section className="hol-panel" aria-labelledby="ct">
                <h2 id="ct">Lead contact</h2>
                <div className="hol-form-grid">
                  <label><span>Full name</span><input value={s.contact.name} autoComplete="name" onChange={(e) => update({ contact: { ...s.contact, name: e.target.value } })} /></label>
                  <label><span>Email</span><input type="email" value={s.contact.email} autoComplete="email" onChange={(e) => update({ contact: { ...s.contact, email: e.target.value } })} /></label>
                  <label><span>Phone / WhatsApp</span><input type="tel" value={s.contact.phone} autoComplete="tel" onChange={(e) => update({ contact: { ...s.contact, phone: e.target.value } })} /></label>
                  <label><span>Lead traveller&apos;s nationality</span>
                    <select value={s.nationality ?? ""} onChange={(e) => update({ nationality: e.target.value })}>
                      <option value="">Choose (for visa guidance)</option>
                      {NATIONALITIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                    </select>
                  </label>
                  <label className="hol-span-2"><span>Special requests (optional)</span><textarea rows={3} maxLength={1000} value={s.specialRequests} onChange={(e) => update({ specialRequests: e.target.value })} placeholder="Dietary needs, celebrations, room preferences…" /></label>
                </div>
              </section>
            </>
          )}

          {s.step === "review" && quote && (
            <>
              <section className="hol-panel" aria-labelledby="pp">
                <h2 id="pp">Price breakdown</h2>
                <table className="hol-table hol-lines">
                  <tbody>
                    {quote.lines.map((l, i) => (
                      <tr key={i}><td>{l.label}{l.quantity > 1 && l.kind !== "TAX" ? <small> × {l.quantity}</small> : null}</td><td>{formatMoney(l.amount, quote.currency)}</td></tr>
                    ))}
                  </tbody>
                  <tfoot><tr><th scope="row">Total</th><td aria-live="polite">{formatMoney(quote.total, quote.currency)}</td></tr></tfoot>
                </table>
                {(quote.appliedRules?.length ?? 0) > 0 && <p className="hol-fine">Offers applied automatically: {quote.appliedRules!.join(", ")}.</p>}
                {(quote.tcsAmount ?? 0) > 0 && <p className="hol-fine">TCS is collected under Indian tax rules and can be claimed back in your income-tax return.</p>}
                <div className="hol-promo">
                  <label htmlFor="hol-promo"><span>Promo code</span></label>
                  {s.promoCode ? (
                    <div className="hol-promo-row"><span className="hol-tag">{s.promoCode}</span>
                      <button type="button" className="hol-link-btn" onClick={() => { update({ promoCode: "" }); setPromoMsg(null); setPromoInput(""); void fetchQuote(s.paymentPlan, ""); }}>Remove</button></div>
                  ) : (
                    <div className="hol-promo-row">
                      <input id="hol-promo" value={promoInput} maxLength={40} autoCapitalize="characters" onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void applyPromo(); } }} />
                      <button type="button" className="tc-btn hol-btn-ghost" onClick={applyPromo} disabled={!promoInput.trim() || quoting}>Apply</button>
                    </div>
                  )}
                  {promoMsg && <p className={promoMsg.ok ? "hol-ok-text" : "hol-field-error"} role="status">{promoMsg.text}</p>}
                </div>
              </section>
              {depositPossible && (
                <section className="hol-panel" aria-labelledby="plan">
                  <h2 id="plan">How would you like to pay?</h2>
                  <div className="hol-plans" role="radiogroup" aria-label="Payment plan">
                    <label className={`hol-plan${s.paymentPlan === "FULL" ? " is-on" : ""}`}>
                      <input type="radio" name="plan" checked={s.paymentPlan === "FULL"} onChange={() => choosePlan("FULL")} />
                      <strong>Pay in full</strong><span>{formatMoney(quote.paymentPlan === "FULL" ? quote.dueNow : quote.total, quote.currency)} today</span>
                    </label>
                    <label className={`hol-plan${s.paymentPlan === "DEPOSIT" ? " is-on" : ""}`}>
                      <input type="radio" name="plan" checked={s.paymentPlan === "DEPOSIT"} onChange={() => choosePlan("DEPOSIT")} />
                      <strong>Pay a deposit</strong>
                      <span>{quote.paymentPlan === "DEPOSIT" ? `${formatMoney(quote.depositAmount, quote.currency)} today, balance by ${formatDate(quote.balanceDueDate)}` : `Balance due ${pkg.payment.balanceDueDays} days before travel`}</span>
                    </label>
                  </div>
                </section>
              )}
              {quote.cancellationPolicy.length > 0 && (
                <section className="hol-panel" aria-labelledby="cp">
                  <h2 id="cp">Cancellation terms</h2>
                  <ul className="hol-tiers">
                    {[...quote.cancellationPolicy].sort((a, b) => b.daysBefore - a.daysBefore).map((t) => <li key={t.daysBefore}><strong>{t.refundPercent}% refund</strong> if cancelled {t.daysBefore}+ days before travel</li>)}
                    <li>No refund after that</li>
                  </ul>
                </section>
              )}
              <section className="hol-panel" aria-labelledby="who">
                <h2 id="who">Travellers</h2>
                <ul className="hol-plain">{s.travellers.map((t, i) => <li key={i}>{[t.title, t.firstName, t.lastName].filter(Boolean).join(" ")} <small className="hol-muted">({t.type.toLowerCase()})</small></li>)}</ul>
                <p className="hol-muted">Confirmation goes to {s.contact.email}.</p>
              </section>
              {payOptions.stripe && payOptions.nomod && (
                <section className="hol-panel" aria-labelledby="pm">
                  <h2 id="pm">Payment method</h2>
                  <div className="hol-plans" role="radiogroup" aria-label="Payment method">
                    <label className={`hol-plan${payMethod === "NOMOD" ? " is-on" : ""}`}>
                      <input type="radio" name="pm" checked={payMethod === "NOMOD"} onChange={() => setPayMethod("NOMOD")} />
                      <strong>Card, Apple Pay, Google Pay</strong><span>Also Tabby / Tamara instalments where available</span>
                    </label>
                    <label className={`hol-plan${payMethod === "STRIPE" ? " is-on" : ""}`}>
                      <input type="radio" name="pm" checked={payMethod === "STRIPE"} onChange={() => setPayMethod("STRIPE")} />
                      <strong>International card</strong><span>Visa, Mastercard, Amex issued outside India and the UAE (Stripe)</span>
                    </label>
                  </div>
                </section>
              )}
              <section className="hol-panel hol-consent" aria-label="Terms and privacy">
                <label className="hol-check">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required aria-required="true" />
                  <span>I accept the <a href={`/holidays/${pkg.slug}#cx`} target="_blank" rel="noopener noreferrer">package terms and cancellation policy</a>, the <a href="/terms" target="_blank" rel="noopener noreferrer">booking terms</a> and the <a href="/privacy" target="_blank" rel="noopener noreferrer">privacy notice</a>.</span>
                </label>
                <label className="hol-check">
                  <input type="checkbox" checked={Boolean(s.marketingOptIn)} onChange={(e) => update({ marketingOptIn: e.target.checked })} />
                  <span>Send me holiday offers by email and WhatsApp (optional, unsubscribe any time).</span>
                </label>
                <Turnstile onToken={setToken} action="book" resetKey={tsReset} />
              </section>
            </>
          )}

          {error && <div className="hol-alert" role="alert">{error}</div>}

          <div className="hol-book-actions">
            {stepIndex > 0 && <button type="button" className="tc-btn hol-btn-ghost" onClick={() => { setError(""); go(steps[stepIndex - 1]); }}>Back</button>}
            {s.step !== "review" ? (
              <button type="button" className="tc-btn tc-btn-dark" onClick={next} disabled={quoting}>{quoting ? "Checking price…" : "Continue"}</button>
            ) : (
              <button type="button" className="tc-btn tc-btn-amber" onClick={pay} disabled={paying || quoting || !quote || !consent}>
                {paying ? "Holding your seats…" : `Pay ${quote ? formatMoney(quote.dueNow, quote.currency) : ""} securely`}
              </button>
            )}
          </div>
          {s.step === "review" && <p className="hol-fine">By paying you agree to the package terms and cancellation policy. Seats are held for 30 minutes while you complete payment.</p>}
        </div>

        <aside className="hol-book-summary" aria-label="Trip summary">
          {pkg.heroImage && (/* eslint-disable-next-line @next/next/no-img-element */ <img src={pkg.heroImage} alt="" />)}
          <div className="hol-book-summary-body">
            <strong>{pkg.title}</strong>
            <dl>
              <div><dt>Dates</dt><dd>{fixed ? (departure ? `${formatDate(departure.startDate)} – ${formatDate(departure.endDate)}` : "—") : (s.travelDate ? formatDate(s.travelDate) : "—")}</dd></div>
              <div><dt>Travellers</dt><dd>{counts.adults} adult{counts.adults === 1 ? "" : "s"}{counts.children ? `, ${counts.children} child${counts.children === 1 ? "" : "ren"}` : ""}{counts.infants ? `, ${counts.infants} infant${counts.infants === 1 ? "" : "s"}` : ""}</dd></div>
              <div><dt>Rooms</dt><dd>{s.rooms.length}</dd></div>
            </dl>
            {quote && (
              <div className="hol-book-total" aria-live="polite">
                <span>Total</span><strong>{formatMoney(quote.total, quote.currency)}</strong>
                {quote.paymentPlan === "DEPOSIT" && <small>{formatMoney(quote.dueNow, quote.currency)} due today</small>}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
