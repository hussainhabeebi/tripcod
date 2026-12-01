"use client";

import { useMemo, useState } from "react";
import { ApproxPrice, WaitlistForm } from "./PackageExtras";
import { addDaysIso, availabilityLabel, formatDate, formatMoney, withLang, type PackageDetail } from "../lib";

export default function BookingCard({ pkg, lang }: { pkg: PackageDetail; lang?: string }) {
  const open = useMemo(() => pkg.departures.filter((d) => d.availability === "AVAILABLE" || d.availability === "FEW_LEFT"), [pkg.departures]);
  const [departureId, setDepartureId] = useState(open[0]?.id ?? "");
  const minDate = addDaysIso(pkg.booking.minAdvanceDays);
  const [date, setDate] = useState("");
  const [showAll, setShowAll] = useState(false);

  const chosen = pkg.departures.find((d) => d.id === departureId);
  const priceFor = (adj = 0) => (pkg.fromPrice == null ? null : Math.round(pkg.fromPrice * (1 + adj / 100)));
  const price = priceFor(chosen?.priceAdjustmentPercent ?? 0);
  const fixed = pkg.type === "FIXED_DEPARTURE";
  const canBook = fixed ? Boolean(chosen) : Boolean(date && date >= minDate);
  const href = withLang(`/holidays/${pkg.slug}/book?${fixed ? `departure=${encodeURIComponent(departureId)}` : `date=${date}`}`, lang);
  const list = showAll ? pkg.departures : pkg.departures.slice(0, 6);

  return (
    <>
      <div className="hol-book-card" id="book">
        <div className="hol-book-price">
          <small>from</small>
          <strong>{formatMoney(price, pkg.currency, true) || "—"}</strong>
          <small>per person, twin sharing</small>
        </div>
        <ApproxPrice amount={price} currency={pkg.currency} />

        {fixed ? (
          pkg.departures.length === 0 ? <p className="hol-muted">No upcoming departures right now. Send us an enquiry and we will tell you when new dates open.</p> : (
            <fieldset className="hol-departures">
              <legend>Choose a departure</legend>
              {list.map((d) => {
                const disabled = d.availability === "SOLD_OUT" || d.availability === "CLOSED";
                return (
                  <label key={d.id} className={`hol-departure${departureId === d.id ? " is-on" : ""}${disabled ? " is-off" : ""}`}>
                    <input type="radio" name="departure" value={d.id} checked={departureId === d.id} disabled={disabled} onChange={() => setDepartureId(d.id)} />
                    <span className="hol-departure-date">{formatDate(d.startDate, { weekday: "short", day: "numeric", month: "short" })} – {formatDate(d.endDate, { day: "numeric", month: "short", year: "numeric" })}</span>
                    <span className={`hol-seat hol-seat-${d.availability.toLowerCase()}`}>{availabilityLabel(d)}</span>
                    {d.priceAdjustmentPercent !== 0 && !disabled && <span className="hol-departure-price">{formatMoney(priceFor(d.priceAdjustmentPercent), pkg.currency, true)}</span>}
                  </label>
                );
              })}
              {pkg.departures.length > 6 && <button type="button" className="hol-link-btn" onClick={() => setShowAll((s) => !s)}>{showAll ? "Show fewer dates" : `Show all ${pkg.departures.length} dates`}</button>}
            </fieldset>
          )
        ) : (
          <label className="hol-field">
            <span>Travel date</span>
            <input type="date" min={minDate} value={date} onChange={(e) => setDate(e.target.value)} />
            <small className="hol-muted">Book at least {pkg.booking.minAdvanceDays} days ahead.</small>
          </label>
        )}

        {fixed && <WaitlistForm slug={pkg.slug} departures={pkg.departures} />}

        {canBook
          ? <a className="tc-btn tc-btn-amber hol-btn-block" href={href}>Book now</a>
          : <button type="button" className="tc-btn tc-btn-amber hol-btn-block" disabled>{fixed ? "Choose a date" : "Pick a travel date"}</button>}
        <ul className="hol-assurances">
          <li>Secure online payment</li>
          {pkg.payment.allowDeposit && <li>Reserve with a {pkg.payment.depositType === "PERCENT" ? `${pkg.payment.depositValue}%` : formatMoney(pkg.payment.depositValue, pkg.currency)} deposit{pkg.payment.depositType === "FIXED" ? " per person" : ""}</li>}
          <li>Seats held for 30 minutes while you pay</li>
        </ul>
        <p className="hol-fine">Questions? <a href="/support">Talk to our holiday team</a></p>
      </div>

      <div className="hol-mobile-bar" role="region" aria-label="Book this holiday">
        <div><small>from</small> <strong>{formatMoney(price, pkg.currency, true)}</strong> <small>pp</small></div>
        {canBook ? <a className="tc-btn tc-btn-amber" href={href}>Book now</a> : <a className="tc-btn tc-btn-amber" href="#book">Choose date</a>}
      </div>
    </>
  );
}
