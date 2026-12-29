import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadPackageDetail } from "./data";
import Gallery from "./Gallery";
import BookingCard from "./BookingCard";
import EnquiryForm from "../EnquiryForm";
import LangSwitcher from "../LangSwitcher";
import { PackageRecommendations } from "../Recommendations";
import { PackageTracker, VisaCheck } from "./PackageExtras";
import { MEAL_LABEL, formatMoney, holidayAlternates, isLang, langDir, titleCase, withLang, type PackageDetail } from "../lib";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string }> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const { lang: rawLang } = await searchParams;
  const lang = isLang(rawLang) ? rawLang : "en";
  const pkg = await loadPackageDetail(slug, lang).catch(() => null);
  if (!pkg) return { title: "Holiday not found — Tripcod" };
  const title = pkg.seoTitle || `${pkg.title} — ${pkg.nights} nights | Tripcod Holidays`;
  const description = pkg.seoDescription || pkg.subtitle || pkg.overview?.slice(0, 160) || `${pkg.nights}-night holiday in ${pkg.destinations.join(", ")}`;
  return {
    title, description,
    alternates: holidayAlternates(`/holidays/${pkg.slug}`, lang),
    openGraph: { title, description, type: "website", url: `https://tripcod.com/holidays/${pkg.slug}`, images: pkg.heroImage ? [{ url: pkg.heroImage }] : undefined },
  };
}

function jsonLd(pkg: PackageDetail) {
  const data: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "TouristTrip",
    name: pkg.title,
    description: pkg.seoDescription || pkg.subtitle || pkg.overview?.slice(0, 300) || undefined,
    image: [pkg.heroImage, ...pkg.gallery].filter(Boolean),
    url: `https://tripcod.com/holidays/${pkg.slug}`,
    touristType: titleCase(pkg.category),
    itinerary: {
      "@type": "ItemList",
      itemListElement: pkg.itinerary.map((d) => ({ "@type": "ListItem", position: d.day, name: `Day ${d.day}: ${d.title}` })),
    },
    provider: { "@type": "TravelAgency", name: "Tripcod Travel Solutions", url: "https://tripcod.com" },
  };
  if (pkg.fromPrice != null) {
    data.offers = {
      "@type": "Offer", price: pkg.fromPrice, priceCurrency: pkg.currency, availability: "https://schema.org/InStock",
      url: `https://tripcod.com/holidays/${pkg.slug}`, description: "Price per person, twin sharing",
    };
  }
  if (pkg.rating && pkg.rating.count > 0) {
    data.aggregateRating = { "@type": "AggregateRating", ratingValue: pkg.rating.avg, reviewCount: pkg.rating.count, bestRating: 5 };
  }
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function Stars({ n }: { n: number }) {
  return <span className="hol-stars" aria-label={`${n} out of 5 stars`}>{"★".repeat(n)}<span aria-hidden="true">{"★".repeat(Math.max(0, 5 - n))}</span></span>;
}

export default async function PackagePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const { lang: rawLang } = await searchParams;
  const lang = isLang(rawLang) ? rawLang : "en";
  const pkg = await loadPackageDetail(slug, lang);
  if (!pkg) notFound();
  const images = [pkg.heroImage, ...pkg.gallery].filter((x): x is string => Boolean(x));
  const tiers = [...pkg.cancellationPolicy].sort((a, b) => b.daysBefore - a.daysBefore);
  const facts = [
    ["Duration", `${pkg.nights} nights / ${pkg.days} days`],
    ["Destinations", pkg.destinations.join(", ") || "—"],
    ...(pkg.departureCity ? [["Starts from", pkg.departureCity]] : []),
    ["Trip type", titleCase(pkg.category)],
    ["Dates", pkg.type === "FIXED_DEPARTURE" ? `${pkg.departures.length} upcoming departures` : pkg.type === "FLEXIBLE" ? "Choose your own date" : "On request"],
    ["Group size", `${pkg.booking.minPax}–${pkg.booking.maxPax} travellers per booking`],
  ];

  return (
    <main className="tc-page hol-page hol-detail" dir={langDir(lang)} lang={lang}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(pkg) }} />
      <PackageTracker slug={pkg.slug} id={pkg.id} title={pkg.title} price={pkg.fromPrice} currency={pkg.currency} />
      <div className="home-shell hol-shell">
        <div className="hol-topbar"><LangSwitcher /></div>
        <nav className="hol-crumbs" aria-label="Breadcrumb"><a href={withLang("/holidays", lang)}>Holidays</a><span aria-hidden="true">›</span><span aria-current="page">{pkg.title}</span></nav>
        <header className="hol-detail-head">
          <div>
            <div className="section-kicker">{titleCase(pkg.category)} · {pkg.nights}N / {pkg.days}D</div>
            <h1>{pkg.title}</h1>
            {pkg.subtitle && <p className="hol-subtitle">{pkg.subtitle}</p>}
          </div>
          {pkg.rating && pkg.rating.count > 0 && (
            <a href="#reviews" className="hol-rating-pill">★ {pkg.rating.avg.toFixed(1)} <span>{pkg.rating.count} review{pkg.rating.count === 1 ? "" : "s"}</span></a>
          )}
        </header>

        <Gallery images={images} title={pkg.title} transitionName={`hol-img-${pkg.id}`} />

        {(pkg.offers?.length ?? 0) > 0 && (
          <ul className="hol-offers" aria-label="Offers">{pkg.offers!.map((o) => <li key={o}><span aria-hidden="true">🏷️</span> {o}</li>)}</ul>
        )}

        <div className="hol-detail-layout">
          <div className="hol-detail-main">
            <dl className="hol-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>

            {pkg.overview && (
              <section className="hol-block" aria-labelledby="ov"><h2 id="ov">Overview</h2>
                {pkg.overview.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
              </section>
            )}

            {pkg.highlights.length > 0 && (
              <section className="hol-block" aria-labelledby="hl"><h2 id="hl">Highlights</h2>
                <ul className="hol-highlights">{pkg.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
              </section>
            )}

            {pkg.itinerary.length > 0 && (
              <section className="hol-block" aria-labelledby="it"><h2 id="it">Day-by-day itinerary</h2>
                <ol className="hol-timeline">
                  {pkg.itinerary.map((d) => (
                    <li key={d.day}>
                      <details open={d.day === 1}>
                        <summary><span className="hol-day">Day {d.day}</span><span className="hol-day-title">{d.title}</span></summary>
                        <div className="hol-day-body">
                          {d.image && (/* eslint-disable-next-line @next/next/no-img-element */ <img src={d.image} alt="" loading="lazy" decoding="async" />)}
                          {d.description?.split(/\n+/).map((p, i) => <p key={i}>{p}</p>)}
                          {d.activities.length > 0 && <ul className="hol-activities">{d.activities.map((a) => <li key={a}>{a}</li>)}</ul>}
                          <div className="hol-day-tags">
                            {d.meals.map((m) => <span key={m} className="hol-tag">{MEAL_LABEL[m]}</span>)}
                            {d.hotelName && <span className="hol-tag hol-tag-hotel">🏨 {d.hotelName}{d.hotelStars ? <> · <Stars n={d.hotelStars} /></> : null}</span>}
                          </div>
                        </div>
                      </details>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {(pkg.hotelTiers?.length ?? 0) > 0 && (
              <section className="hol-block" aria-labelledby="ht"><h2 id="ht">Hotel options</h2>
                <ul className="hol-tier-list">
                  <li><strong>Standard</strong><span>Hotels as listed in the itinerary</span><em>Included</em></li>
                  {pkg.hotelTiers!.map((t) => (
                    <li key={t.code}><strong>{t.name}</strong><span>{t.description ?? ""}</span><em>+{formatMoney(t.supplementPerPerson, pkg.currency)} per person</em></li>
                  ))}
                </ul>
                <p className="hol-fine">Choose your hotel category when you book.</p>
              </section>
            )}

            {(pkg.inclusions.length > 0 || pkg.exclusions.length > 0) && (
              <section className="hol-block hol-inex" aria-labelledby="inc"><h2 id="inc" className="sr-only">What&apos;s included</h2>
                {pkg.inclusions.length > 0 && <div><h3>Included</h3><ul className="hol-list-yes">{pkg.inclusions.map((x) => <li key={x}>{x}</li>)}</ul></div>}
                {pkg.exclusions.length > 0 && <div><h3>Not included</h3><ul className="hol-list-no">{pkg.exclusions.map((x) => <li key={x}>{x}</li>)}</ul></div>}
              </section>
            )}

            {pkg.mapPoints.length > 0 && (
              <section className="hol-block" aria-labelledby="map"><h2 id="map">Where you&apos;ll go</h2>
                <ol className="hol-places">
                  {pkg.mapPoints.map((p, i) => (
                    <li key={`${p.name}-${i}`}>
                      <span className="hol-place-num" aria-hidden="true">{i + 1}</span>
                      <span>{p.name}</span>
                      <a href={`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=12/${p.lat}/${p.lng}`} target="_blank" rel="noopener noreferrer">View map ↗</a>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {pkg.prices.length > 0 && (
              <section className="hol-block" aria-labelledby="pr"><h2 id="pr">Prices per person</h2>
                <div className="hol-table-wrap">
                  <table className="hol-table">
                    <thead><tr><th scope="col">Room</th><th scope="col">Adult</th><th scope="col">Child with bed</th><th scope="col">Child no bed</th><th scope="col">Infant</th></tr></thead>
                    <tbody>{pkg.prices.map((p) => (
                      <tr key={p.roomType}><th scope="row">{titleCase(p.roomType)}</th><td>{formatMoney(p.adult, p.currency)}</td><td>{p.childWithBed ? formatMoney(p.childWithBed, p.currency) : "—"}</td><td>{p.childNoBed ? formatMoney(p.childNoBed, p.currency) : "—"}</td><td>{p.infant ? formatMoney(p.infant, p.currency) : "Free"}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
                <p className="hol-fine">
                  {pkg.taxPercent > 0 ? `${pkg.taxMode === "GST_INDIA" ? "GST" : pkg.taxMode === "VAT_UAE" ? "VAT" : "Taxes"} of ${pkg.taxPercent}% is added at checkout. ` : ""}
                  {pkg.tcsApplicable && pkg.currency === "INR" ? `TCS of ${pkg.tcsPercent}% applies to INR payments for overseas packages and can be claimed in your income-tax return. ` : ""}
                  Some departure dates have a seasonal price change, shown when you pick the date.
                </p>
              </section>
            )}

            <VisaCheck slug={pkg.slug} />

            {tiers.length > 0 && (
              <section className="hol-block" aria-labelledby="cx"><h2 id="cx">Cancellation policy</h2>
                <div className="hol-table-wrap">
                  <table className="hol-table">
                    <thead><tr><th scope="col">If you cancel</th><th scope="col">Refund of amount paid</th></tr></thead>
                    <tbody>{tiers.map((t, i) => {
                      const upper = i > 0 ? tiers[i - 1].daysBefore - 1 : null;
                      const label = upper == null ? `${t.daysBefore}+ days before travel` : t.daysBefore === upper ? `${t.daysBefore} days before travel` : `${t.daysBefore}–${upper} days before travel`;
                      return <tr key={t.daysBefore}><td>{label}</td><td>{t.refundPercent}%</td></tr>;
                    })}
                      <tr><td>Later than that</td><td>No refund</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {pkg.terms && (
              <section className="hol-block" aria-labelledby="tm">
                <details className="hol-terms"><summary><h2 id="tm">Terms &amp; conditions</h2></summary>
                  {pkg.terms.split(/\n+/).map((p, i) => <p key={i}>{p}</p>)}
                </details>
              </section>
            )}

            <section className="hol-block" id="reviews" aria-labelledby="rv"><h2 id="rv">Traveller reviews</h2>
              {pkg.aiReviewSummary && pkg.aiReviewSummary.reviewCount > 1 && (
                <div className="hol-ai-summary">
                  <div className="hol-ai-summary-head"><strong>Summary of verified reviews</strong><small>AI summary of {pkg.aiReviewSummary.reviewCount} reviews</small></div>
                  <p>{pkg.aiReviewSummary.text}</p>
                  <div className="hol-procon">
                    {pkg.aiReviewSummary.pros.length > 0 && <div><h3>Guests loved</h3><ul className="hol-list-yes">{pkg.aiReviewSummary.pros.map((x) => <li key={x}>{x}</li>)}</ul></div>}
                    {pkg.aiReviewSummary.cons.length > 0 && <div><h3>Good to know</h3><ul className="hol-list-note">{pkg.aiReviewSummary.cons.map((x) => <li key={x}>{x}</li>)}</ul></div>}
                  </div>
                </div>
              )}
              {pkg.reviews.length === 0 ? <p className="hol-muted">No reviews yet. Travellers can review this holiday after their trip.</p> : (
                <ul className="hol-reviews">{pkg.reviews.map((r) => (
                  <li key={r.id}>
                    <div className="hol-review-head"><Stars n={r.rating} /><strong>{r.title || "Review"}</strong></div>
                    <p>{r.body}</p>
                    <small>{r.authorName}{r.verified === true && <span className="hol-verified" title="Wrote this review after booking with Tripcod"> ✓ Verified traveller</span>}</small>
                  </li>
                ))}</ul>
              )}
            </section>
          </div>

          <aside className="hol-detail-aside" aria-label={pkg.type === "CUSTOM_QUOTE" ? "Request a quote" : "Book this holiday"}>
            {pkg.type === "CUSTOM_QUOTE" || !pkg.booking.bookable ? (
              <div className="hol-book-card">
                <h2>Request a tailored quote</h2>
                <p className="hol-muted">This trip is priced on request for your dates and group.</p>
                <EnquiryForm packageSlug={pkg.slug} packageTitle={pkg.title} />
              </div>
            ) : (
              <BookingCard pkg={pkg} lang={lang} />
            )}
          </aside>
        </div>

        <PackageRecommendations slug={pkg.slug} lang={lang} />
      </div>
    </main>
  );
}
