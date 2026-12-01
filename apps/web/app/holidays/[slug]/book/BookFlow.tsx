"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ROOM_BEDS, ROOM_LABEL, accessTokenKey, addDaysIso, availabilityLabel, defaultRoom, formatDate, formatMoney, holidayApi, roomProblem,
  type Booking, type PackageDetail, type Quote, type RoomSelection, type RoomType, type Traveller,
} from "../../lib";

type Step = "trip" | "extras" | "travellers" | "review";
interface Contact { name: string; email: string; phone: string }
interface Saved {
  departureId: string; travelDate: string; rooms: RoomSelection[]; addons: Record<string, number>;
  travellers: Traveller[]; contact: Contact; specialRequests: string; paymentPlan: "FULL" | "DEPOSIT"; step: Step;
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

export default function BookFlow({ pkg, initialDeparture, initialDate }: { pkg: PackageDetail; initialDeparture: string | null; initialDate: string | null }) {
  const storageKey = `tripcod_hol_book_${pkg.slug}`;
  const fixed = pkg.type === "FIXED_DEPARTURE";
  const minDate = addDaysIso(pkg.booking.minAdvanceDays);
  const roomTypes = useMemo(() => (["TWIN", "SINGLE", "TRIPLE"] as RoomType[]).filter((t) => pkg.prices.some((p) => p.roomType === t)), [pkg.prices]);
  const addons = pkg.addons.filter((a) => a.price != null);
  const steps: Step[] = addons.length ? ["trip", "extras", "travellers", "review"] : ["trip", "travellers", "review"];

  const firstOpen = pkg.departures.find((d) => d.availability === "AVAILABLE" || d.availability === "FEW_LEFT");
  const [s, setS] = useState<Saved>(() => ({
    departureId: initialDeparture && pkg.departures.some((d) => d.id === initialDeparture) ? initialDeparture : firstOpen?.id ?? "",
    travelDate: initialDate && initialDate >= minDate ? initialDate : "",
    rooms: [defaultRoom(roomTypes[0] ?? "TWIN")], addons: {}, travellers: [],
    contact: { name: "", email: "", phone: "" }, specialRequests: "", paymentPlan: "FULL", step: "trip",
  }));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState("");
  const [paying, setPaying] = useState(false);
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

  const quoteBody = (plan = s.paymentPlan) => ({
    currency: pkg.currency,
    ...(fixed ? { departureId: s.departureId } : { travelDate: s.travelDate }),
    rooms: s.rooms,
    addons: Object.entries(s.addons).filter(([, q]) => q > 0).map(([addonId, quantity]) => ({ addonId, quantity })),
    paymentPlan: plan,
  });

  async function fetchQuote(plan = s.paymentPlan) {
    setQuoting(true); setError("");
    try {
      const q = await holidayApi<Quote>(`/${encodeURIComponent(pkg.slug)}/quote`, { method: "POST", body: JSON.stringify(quoteBody(plan)) });
      setQuote(q);
      return q;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not price this selection");
      return null;
    } finally { setQuoting(false); }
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
    setPaying(true); setError("");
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
          }),
        },
      );
      try { localStorage.setItem(accessTokenKey(res.booking.reference), res.accessToken); sessionStorage.removeItem(storageKey); } catch {}
      window.location.assign(res.payment?.paymentUrl ?? res.bookingUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create your booking");
      setPaying(false);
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

          {s.step === "extras" && (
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
                  <tfoot><tr><th scope="row">Total</th><td>{formatMoney(quote.total, quote.currency)}</td></tr></tfoot>
                </table>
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
            </>
          )}

          {error && <div className="hol-alert" role="alert">{error}</div>}

          <div className="hol-book-actions">
            {stepIndex > 0 && <button type="button" className="tc-btn hol-btn-ghost" onClick={() => { setError(""); go(steps[stepIndex - 1]); }}>Back</button>}
            {s.step !== "review" ? (
              <button type="button" className="tc-btn tc-btn-dark" onClick={next} disabled={quoting}>{quoting ? "Checking price…" : "Continue"}</button>
            ) : (
              <button type="button" className="tc-btn tc-btn-amber" onClick={pay} disabled={paying || quoting || !quote}>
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
