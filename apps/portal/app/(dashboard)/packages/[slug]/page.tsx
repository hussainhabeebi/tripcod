"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, money } from "../../../../lib/api";
import {
  fmtDay, ROOM_BEDS, ROOM_LABEL, title, TYPE_LABEL,
  type PackageBooking, type PackageDetail, type PaymentLink, type Quote, type Room, type RoomType, type Traveller, type WalletPayment,
} from "../../../../lib/packages";
import { useMe } from "../../Shell";

const CURRENCIES = ["INR", "AED", "USD"];
const MEAL: Record<string, string> = { B: "Breakfast", L: "Lunch", D: "Dinner" };
const newRoom = (): Room => ({ roomType: "TWIN", adults: 2, childrenWithBed: 0, childrenNoBed: 0, infants: 0 });
const errText = (e: unknown) => (e instanceof ApiError ? `${e.message}${e.code ? ` (${e.code})` : ""}` : e instanceof Error ? e.message : "Something went wrong");

export default function PackageDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { me, reload } = useMe();
  const [currency, setCurrency] = useState("");
  const [pkg, setPkg] = useState<PackageDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { if (!currency && me) setCurrency(CURRENCIES.includes(me.agent.currency) ? me.agent.currency : "INR"); }, [me, currency]);
  useEffect(() => {
    if (!currency) return;
    api<PackageDetail>(`/api/agent/packages/${encodeURIComponent(slug)}?currency=${currency}`)
      .then((d) => { setPkg(d); setError(""); })
      .catch((e) => setError(errText(e)));
  }, [slug, currency]);

  if (error && !pkg) return <div><a href="/packages">← Holiday packages</a><div className="banner bad" style={{ marginTop: 12 }}>{error}</div></div>;
  if (!pkg) return <p className="empty"><span className="spin" /> Loading…</p>;

  return (
    <div>
      <a href="/packages">← Holiday packages</a>
      <div className="page-head" style={{ marginTop: 8 }}>
        <div>
          <h1>{pkg.title}</h1>
          <p>{pkg.subtitle ?? pkg.destinations.join(" · ")} · {pkg.nights} nights / {pkg.days} days{pkg.departureCity ? ` · from ${pkg.departureCity}` : ""}</p>
          <div className="chips"><span className="chip">{title(pkg.category)}</span><span className="chip">{TYPE_LABEL[pkg.type]}</span>
            {pkg.agentCommissionPercent ? <span className="chip">Your commission {pkg.agentCommissionPercent}%</span> : null}</div>
        </div>
        <label className="f" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>Currency
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {(pkg.availableCurrencies.length ? pkg.availableCurrencies : CURRENCIES).map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
      </div>

      <div className="grid g2" style={{ alignItems: "start" }}>
        <div className="stack">
          {pkg.heroImage && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={pkg.heroImage} alt="" style={{ width: "100%", maxHeight: 280, objectFit: "cover", borderRadius: 12 }} />
          )}
          {pkg.overview && <div className="card"><h2>Overview</h2><p style={{ whiteSpace: "pre-line", margin: 0 }}>{pkg.overview}</p></div>}
          {pkg.highlights.length > 0 && <div className="card"><h2>Highlights</h2><ul style={{ margin: 0, paddingLeft: 18 }}>{pkg.highlights.map((h) => <li key={h}>{h}</li>)}</ul></div>}
          <div className="card">
            <h2>Itinerary</h2>
            {pkg.itinerary.length === 0 ? <p className="muted">Itinerary shared on request.</p> : pkg.itinerary.map((d) => (
              <div key={d.day} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                <b>Day {d.day}: {d.title}</b>
                {d.description && <p className="small" style={{ margin: "4px 0", whiteSpace: "pre-line" }}>{d.description}</p>}
                <div className="muted small">
                  {d.meals.length ? `Meals: ${d.meals.map((m) => MEAL[m] ?? m).join(", ")}` : "No meals"}
                  {d.hotelName ? ` · Hotel: ${d.hotelName}${d.hotelStars ? ` (${d.hotelStars}★)` : ""}` : ""}
                  {d.activities.length ? ` · ${d.activities.join(", ")}` : ""}
                </div>
              </div>
            ))}
          </div>
          <div className="grid g2">
            <div className="card"><h2>Included</h2>{pkg.inclusions.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{pkg.inclusions.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="muted">—</p>}</div>
            <div className="card"><h2>Not included</h2>{pkg.exclusions.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{pkg.exclusions.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="muted">—</p>}</div>
          </div>
          <div className="card">
            <h2>Cancellation</h2>
            {pkg.cancellationPolicy.length === 0 ? <p className="muted small">Non-refundable unless agreed with our team.</p> : (
              <table className="t"><thead><tr><th>Cancelled</th><th className="num">Refund of amount paid</th></tr></thead>
                <tbody>{[...pkg.cancellationPolicy].sort((a, b) => b.daysBefore - a.daysBefore).map((t) => (
                  <tr key={t.daysBefore}><td>{t.daysBefore}+ days before travel</td><td className="num">{t.refundPercent}%</td></tr>
                ))}<tr><td className="muted">Later than that</td><td className="num muted">0%</td></tr></tbody></table>
            )}
            {pkg.terms && <details style={{ marginTop: 8 }}><summary className="small">Terms & conditions</summary><p className="small" style={{ whiteSpace: "pre-line" }}>{pkg.terms}</p></details>}
          </div>
          {pkg.type === "FIXED_DEPARTURE" && (
            <div className="card flush">
              <div style={{ padding: "14px 16px 0" }}><h2>Departures</h2></div>
              {pkg.departures.length === 0 ? <p className="empty">No open departures right now.</p> : (
                <div className="table-wrap"><table className="t">
                  <thead><tr><th>Dates</th><th className="num">Seats left</th><th>Price</th><th>Note</th></tr></thead>
                  <tbody>{pkg.departures.map((d) => (
                    <tr key={d.id}>
                      <td>{fmtDay(d.startDate)} – {fmtDay(d.endDate)}</td>
                      <td className="num"><span className={`badge ${d.availability === "AVAILABLE" ? "b-green" : d.availability === "FEW_LEFT" ? "b-amber" : "b-grey"}`}>{d.availability === "SOLD_OUT" ? "Sold out" : d.availability === "CLOSED" ? "Closed" : d.seatsLeft}</span></td>
                      <td className="small">{d.priceAdjustmentPercent ? `${d.priceAdjustmentPercent > 0 ? "+" : ""}${d.priceAdjustmentPercent}%` : "Standard"}</td>
                      <td className="small muted">{d.note ?? ""}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
          )}
        </div>

        <div className="stack" style={{ position: "sticky", top: 12 }}>
          {pkg.type === "CUSTOM_QUOTE" || !pkg.booking.bookable
            ? <EnquiryForm pkg={pkg} me={me} />
            : <BookingForm pkg={pkg} currency={currency} onBooked={reload} />}
        </div>
      </div>
    </div>
  );
}

// ── Booking ──────────────────────────────────────────────────────────────────

function BookingForm({ pkg, currency, onBooked }: { pkg: PackageDetail; currency: string; onBooked: () => void }) {
  const open = pkg.departures.filter((d) => d.availability === "AVAILABLE" || d.availability === "FEW_LEFT");
  const minDate = useMemo(() => { const d = new Date(); d.setDate(d.getDate() + pkg.booking.minAdvanceDays); return d.toISOString().slice(0, 10); }, [pkg.booking.minAdvanceDays]);
  const [departureId, setDepartureId] = useState(open[0]?.id ?? "");
  const [travelDate, setTravelDate] = useState("");
  const [rooms, setRooms] = useState<Room[]>([newRoom()]);
  const [addons, setAddons] = useState<Record<string, number>>({});
  const [plan, setPlan] = useState<"FULL" | "DEPOSIT">("FULL");
  const [travellers, setTravellers] = useState<Traveller[]>([]);
  const [contact, setContact] = useState({ name: "", email: "", phone: "" });
  const [requests, setRequests] = useState("");
  const [payWith, setPayWith] = useState<"WALLET" | "LINK">("WALLET");
  const [hotelTier, setHotelTier] = useState("");
  const [promoInput, setPromoInput] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ booking: PackageBooking; payment?: PaymentLink; walletPayment?: WalletPayment } | null>(null);
  const [copied, setCopied] = useState(false);

  const counts = useMemo(() => ({
    adults: rooms.reduce((s, r) => s + r.adults, 0),
    children: rooms.reduce((s, r) => s + r.childrenWithBed + r.childrenNoBed, 0),
    infants: rooms.reduce((s, r) => s + r.infants, 0),
  }), [rooms]);

  // Keep one traveller row per person, preserving typed names.
  useEffect(() => {
    setTravellers((prev) => {
      const take = (type: Traveller["type"], n: number) => {
        const have = prev.filter((t) => t.type === type);
        return Array.from({ length: n }, (_, i) => have[i] ?? { type, title: type === "ADULT" ? "MR" : "MSTR", firstName: "", lastName: "" });
      };
      return [...take("ADULT", counts.adults), ...take("CHILD", counts.children), ...take("INFANT", counts.infants)];
    });
  }, [counts.adults, counts.children, counts.infants]);

  const quoteBody = useMemo(() => ({
    currency,
    ...(pkg.type === "FIXED_DEPARTURE" ? { departureId } : { travelDate }),
    rooms,
    addons: Object.entries(addons).filter(([, q]) => q > 0).map(([addonId, quantity]) => ({ addonId, quantity })),
    paymentPlan: plan,
    ...(hotelTier ? { hotelTier } : {}),
    ...(promoCode ? { promoCode } : {}),
  }), [currency, pkg.type, departureId, travelDate, rooms, addons, plan, hotelTier, promoCode]);

  const ready = pkg.type === "FIXED_DEPARTURE" ? !!departureId : !!travelDate;

  useEffect(() => {
    if (!ready) { setQuote(null); return; }
    let live = true;
    setQuoting(true);
    const t = setTimeout(() => {
      api<Quote>(`/api/agent/packages/${encodeURIComponent(pkg.slug)}/quote`, { json: quoteBody })
        .then((q) => { if (live) { setQuote(q); setQuoteErr(""); } })
        .catch((e) => { if (live) { setQuote(null); setQuoteErr(errText(e)); } })
        .finally(() => { if (live) setQuoting(false); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [quoteBody, ready, pkg.slug]);

  function setRoom(i: number, patch: Partial<Room>) {
    setRooms((rs) => rs.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, ...patch };
      // Fill the room's beds: adults + children with bed = beds for the room type.
      const beds = ROOM_BEDS[next.roomType];
      if (patch.roomType) { next.adults = Math.min(Math.max(next.adults, 1), beds); next.childrenWithBed = beds - next.adults; }
      if (patch.adults !== undefined) next.childrenWithBed = Math.max(0, beds - next.adults);
      return next;
    }));
  }
  const roomTypes = (["SINGLE", "TWIN", "TRIPLE"] as RoomType[]).filter((rt) => pkg.prices.some((p) => p.roomType === rt));

  async function book(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (travellers.some((t) => !t.firstName.trim() || !t.lastName.trim())) { setError("Enter the first and last name of every traveller."); return; }
    setBusy(true);
    try {
      const res = await api<{ booking: PackageBooking; payment?: PaymentLink; walletPayment?: WalletPayment }>(`/api/agent/packages/${encodeURIComponent(pkg.slug)}/book`, {
        json: {
          ...quoteBody, contact, payWith,
          travellers: travellers.map((t) => ({ type: t.type, ...(t.title ? { title: t.title } : {}), firstName: t.firstName.trim(), lastName: t.lastName.trim() })),
          ...(requests.trim() ? { specialRequests: requests.trim() } : {}),
        },
      });
      setDone(res);
      if (res.walletPayment) onBooked();
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  }

  if (done) {
    const b = done.booking;
    return (
      <div className="card stack">
        <div className="banner ok"><b>Booked: {b.reference}</b><br />{b.packageTitle}, {fmtDay(b.travelDate)} – {fmtDay(b.returnDate)}, {b.paxCount} traveller(s).</div>
        {done.walletPayment && (
          <dl className="kv">
            <dt>Paid from wallet</dt><dd>{money(done.walletPayment.paid, b.currency)} ({done.walletPayment.kind.toLowerCase()})</dd>
            <dt>Wallet balance</dt><dd>{money(done.walletPayment.walletBalance, b.currency)}</dd>
            {b.outstandingAmount > 0 && <><dt>Balance due</dt><dd>{money(b.outstandingAmount, b.currency)}{b.balanceDueDate ? ` by ${fmtDay(b.balanceDueDate)}` : ""}</dd></>}
          </dl>
        )}
        {done.payment && (
          <div className="stack">
            <p style={{ margin: 0 }}>Send this link to your customer. Seats are held until it is paid ({money(done.payment.amount, done.payment.currency)}, {done.payment.kind.toLowerCase()}).</p>
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input className="in" readOnly value={done.payment.paymentUrl} style={{ flex: 1 }} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="btn" onClick={() => { void navigator.clipboard.writeText(done.payment!.paymentUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>{copied ? "Copied" : "Copy"}</button>
            </div>
            <a className="btn sm" href={done.payment.paymentUrl} target="_blank" rel="noopener noreferrer" style={{ alignSelf: "flex-start" }}>Open payment page ↗</a>
          </div>
        )}
        <div className="row"><a className="btn primary" href={`/packages/bookings/${b.reference}`}>View booking</a><a className="btn" href="/packages">Book another</a></div>
      </div>
    );
  }

  return (
    <form className="card stack" onSubmit={book}>
      <h2>Book this package</h2>

      {pkg.type === "FIXED_DEPARTURE" ? (
        <label className="f">Departure
          <select required value={departureId} onChange={(e) => setDepartureId(e.target.value)}>
            {open.length === 0 && <option value="">No open departures</option>}
            {open.map((d) => <option key={d.id} value={d.id}>{fmtDay(d.startDate)} – {fmtDay(d.endDate)} · {d.seatsLeft} seats left{d.priceAdjustmentPercent ? ` · ${d.priceAdjustmentPercent > 0 ? "+" : ""}${d.priceAdjustmentPercent}%` : ""}</option>)}
          </select>
        </label>
      ) : (
        <label className="f">Travel date<input type="date" required min={minDate} value={travelDate} onChange={(e) => setTravelDate(e.target.value)} /></label>
      )}

      <div className="stack">
        {rooms.map((r, i) => (
          <div key={i} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
            <div className="row between"><b className="small">Room {i + 1}</b>{rooms.length > 1 && <button type="button" className="btn ghost sm" onClick={() => setRooms((rs) => rs.filter((_, j) => j !== i))}>Remove</button>}</div>
            <div className="grid g3" style={{ marginTop: 6 }}>
              <label className="f">Room<select value={r.roomType} onChange={(e) => setRoom(i, { roomType: e.target.value as RoomType })}>
                {(roomTypes.length ? roomTypes : (["TWIN"] as RoomType[])).map((rt) => <option key={rt} value={rt}>{ROOM_LABEL[rt]}</option>)}
              </select></label>
              <label className="f">Adults<select value={r.adults} onChange={(e) => setRoom(i, { adults: Number(e.target.value) })}>
                {Array.from({ length: ROOM_BEDS[r.roomType] }, (_, k) => k + 1).map((n) => <option key={n}>{n}</option>)}
              </select></label>
              <label className="f">Child with bed<input readOnly value={r.childrenWithBed} title="Fills the remaining beds" /></label>
              <label className="f">Child, no bed<select value={r.childrenNoBed} onChange={(e) => setRoom(i, { childrenNoBed: Number(e.target.value) })}>{[0, 1, 2].map((n) => <option key={n}>{n}</option>)}</select></label>
              <label className="f">Infants<select value={r.infants} onChange={(e) => setRoom(i, { infants: Number(e.target.value) })}>{[0, 1, 2].map((n) => <option key={n}>{n}</option>)}</select></label>
            </div>
          </div>
        ))}
        {rooms.length < 10 && <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} onClick={() => setRooms((rs) => [...rs, newRoom()])}>+ Add room</button>}
        <p className="muted small" style={{ margin: 0 }}>{pkg.booking.minPax > 1 ? `Minimum ${pkg.booking.minPax} travellers. ` : ""}Maximum {pkg.booking.maxPax} per booking.</p>
      </div>

      {pkg.addons.length > 0 && (
        <div className="stack">
          <b className="small">Add-ons</b>
          {pkg.addons.map((a) => (
            <label key={a.id} className="row" style={{ justifyContent: "space-between", fontSize: 14 }}>
              <span>
                <input type="checkbox" disabled={a.price == null} checked={!!addons[a.id]} onChange={(e) => setAddons((s) => ({ ...s, [a.id]: e.target.checked ? 1 : 0 }))} /> {a.name}
                {a.description && <span className="muted small"> · {a.description}</span>}
              </span>
              <span className="small">{a.price == null ? `Not in ${currency}` : `${money(a.price, currency)} ${a.pricing === "PER_PERSON" ? "/ person" : "/ booking"}`}</span>
            </label>
          ))}
        </div>
      )}

      {(pkg.hotelTiers?.length ?? 0) > 0 && (
        <label className="f">Hotel category
          <select value={hotelTier} onChange={(e) => setHotelTier(e.target.value)}>
            <option value="">Standard (as in the itinerary)</option>
            {pkg.hotelTiers!.map((t) => <option key={t.code} value={t.code}>{t.name} · +{money(t.supplementPerPerson, currency)} per person</option>)}
          </select>
        </label>
      )}

      <div className="f">Promo code
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input className="in" value={promoInput} maxLength={40} placeholder="Optional" onChange={(e) => setPromoInput(e.target.value.toUpperCase())} style={{ flex: 1 }} />
          {promoCode
            ? <button type="button" className="btn sm" onClick={() => { setPromoCode(""); setPromoInput(""); }}>Remove</button>
            : <button type="button" className="btn sm" disabled={!promoInput.trim()} onClick={() => setPromoCode(promoInput.trim())}>Apply</button>}
        </div>
        {promoCode && quote && quote.promoCode === promoCode && <span className="small" style={{ color: "var(--ok, #166534)" }}>{promoCode} applied: − {money(quote.discountAmount ?? 0, quote.currency)}</span>}
      </div>

      {pkg.payment.allowDeposit && (
        <label className="f">Payment
          <select value={plan} onChange={(e) => setPlan(e.target.value as "FULL" | "DEPOSIT")}>
            <option value="FULL">Pay in full</option>
            <option value="DEPOSIT">Deposit now ({pkg.payment.depositType === "PERCENT" ? `${pkg.payment.depositValue}%` : `${money(pkg.payment.depositValue, currency)} per person`}), balance {pkg.payment.balanceDueDays} days before travel</option>
          </select>
        </label>
      )}

      <div style={{ background: "#f8fafc", borderRadius: 10, padding: 12 }}>
        {!ready ? <p className="muted small" style={{ margin: 0 }}>Choose a date to see the price.</p>
          : quoting && !quote ? <p className="muted small" style={{ margin: 0 }}><span className="spin" /> Pricing…</p>
            : quoteErr ? <div className="banner bad" style={{ margin: 0 }}>{quoteErr}</div>
              : quote && (
                <div className="stack" style={{ gap: 6, opacity: quoting ? 0.6 : 1 }}>
                  <table className="t"><tbody>
                    {quote.lines.map((l, i) => <tr key={i}><td className="small">{l.label}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</td><td className="num small">{money(l.amount, quote.currency)}</td></tr>)}
                    <tr><td><b>Selling total</b></td><td className="num"><b>{money(quote.total, quote.currency)}</b></td></tr>
                    <tr><td className="small">Your commission</td><td className="num small" style={{ color: "var(--ok, #166534)" }}>− {money(quote.agentCommission, quote.currency)}</td></tr>
                    <tr><td><b>Net payable</b></td><td className="num"><b>{money(quote.agentNetAmount, quote.currency)}</b></td></tr>
                    {quote.paymentPlan === "DEPOSIT" && <tr><td className="small">Due now (deposit)</td><td className="num small"><b>{money(quote.dueNow, quote.currency)}</b></td></tr>}
                  </tbody></table>
                  {(quote.appliedRules?.length ?? 0) > 0 && <p className="muted small" style={{ margin: 0 }}>Offers applied: {quote.appliedRules!.join(", ")}</p>}
                  {quote.paymentPlan === "DEPOSIT" && quote.balanceDueDate && <p className="muted small" style={{ margin: 0 }}>Balance {money(quote.agentNetAmount - quote.dueNow, quote.currency)} due by {fmtDay(quote.balanceDueDate)}.</p>}
                </div>
              )}
      </div>

      <div className="stack">
        <b className="small">Travellers (as on passport)</b>
        {travellers.map((t, i) => (
          <div key={i} className="grid g3">
            <label className="f">{t.type === "ADULT" ? "Adult" : t.type === "CHILD" ? "Child" : "Infant"} {travellers.slice(0, i + 1).filter((x) => x.type === t.type).length} · Title
              <select value={t.title ?? ""} onChange={(e) => setTravellers((ts) => ts.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}>
                {(t.type === "ADULT" ? ["MR", "MRS", "MS"] : ["MSTR", "MISS"]).map((o) => <option key={o}>{o}</option>)}
              </select>
            </label>
            <label className="f">First name<input required value={t.firstName} onChange={(e) => setTravellers((ts) => ts.map((x, j) => (j === i ? { ...x, firstName: e.target.value } : x)))} /></label>
            <label className="f">Last name<input required value={t.lastName} onChange={(e) => setTravellers((ts) => ts.map((x, j) => (j === i ? { ...x, lastName: e.target.value } : x)))} /></label>
          </div>
        ))}
      </div>

      <div className="stack">
        <b className="small">Customer contact</b>
        <div className="grid g3">
          <label className="f">Name<input required minLength={2} value={contact.name} onChange={(e) => setContact((c) => ({ ...c, name: e.target.value }))} /></label>
          <label className="f">Email<input required type="email" value={contact.email} onChange={(e) => setContact((c) => ({ ...c, email: e.target.value }))} /></label>
          <label className="f">Phone<input required minLength={7} value={contact.phone} onChange={(e) => setContact((c) => ({ ...c, phone: e.target.value }))} /></label>
        </div>
        <label className="f">Special requests (optional)<textarea value={requests} onChange={(e) => setRequests(e.target.value)} maxLength={1000} /></label>
      </div>

      <div className="tabs" style={{ margin: 0 }}>
        <button type="button" className={payWith === "WALLET" ? "on" : ""} onClick={() => setPayWith("WALLET")}>Pay from wallet</button>
        <button type="button" className={payWith === "LINK" ? "on" : ""} onClick={() => setPayWith("LINK")}>Send payment link</button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>{payWith === "WALLET"
        ? `The net amount${plan === "DEPOSIT" ? " (deposit)" : ""} is taken from your wallet and the booking is confirmed at once. Your wallet must be in ${currency}.`
        : "We hold the seats and give you a card payment link for your customer. The booking is confirmed when it is paid."}</p>

      {error && <div className="banner bad">{error}</div>}
      <button className="btn primary" disabled={busy || !quote || quoting}>{busy ? "Booking…" : payWith === "WALLET" ? `Book & pay ${quote ? money(quote.dueNow, quote.currency) : ""}` : "Book & get payment link"}</button>
    </form>
  );
}

// ── Enquiry (quote-only packages) ────────────────────────────────────────────

function EnquiryForm({ pkg, me }: { pkg: PackageDetail; me: ReturnType<typeof useMe>["me"] }) {
  const [f, setF] = useState({ name: "", email: "", phone: "", travelMonth: "", adults: 2, children: 0, budget: "", message: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  useEffect(() => { if (me) setF((x) => ({ ...x, name: x.name || me.user.name, email: x.email || me.user.email, phone: x.phone || me.agent.phone })); }, [me]);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      await api("/api/agent/packages/enquiries", {
        json: {
          packageId: pkg.id, name: f.name, email: f.email, phone: f.phone, adults: Number(f.adults), children: Number(f.children),
          ...(f.travelMonth ? { travelMonth: f.travelMonth } : {}), ...(f.budget ? { budget: f.budget } : {}), ...(f.message ? { message: f.message } : {}),
        },
      });
      setSent(true);
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  }

  if (sent) return <div className="card"><div className="banner ok">Thanks! Our holiday team will send you a quote for {pkg.title} shortly.</div></div>;
  return (
    <form className="card stack" onSubmit={send}>
      <h2>Get a quote</h2>
      <p className="muted small" style={{ margin: 0 }}>This package is priced on request. Tell us about the trip and we will quote you a net price.</p>
      <div className="grid g3">
        <label className="f">Your name<input required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="f">Email<input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label className="f">Phone<input required minLength={7} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label className="f">Travel month<input type="month" value={f.travelMonth} onChange={(e) => setF({ ...f, travelMonth: e.target.value })} /></label>
        <label className="f">Adults<input type="number" min={1} max={200} value={f.adults} onChange={(e) => setF({ ...f, adults: Number(e.target.value) })} /></label>
        <label className="f">Children<input type="number" min={0} max={100} value={f.children} onChange={(e) => setF({ ...f, children: Number(e.target.value) })} /></label>
      </div>
      <label className="f">Budget (optional)<input value={f.budget} maxLength={80} onChange={(e) => setF({ ...f, budget: e.target.value })} /></label>
      <label className="f">Notes (optional)<textarea value={f.message} maxLength={2000} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
      {error && <div className="banner bad">{error}</div>}
      <button className="btn primary" disabled={busy} style={{ alignSelf: "flex-start" }}>{busy ? "Sending…" : "Send enquiry"}</button>
    </form>
  );
}
