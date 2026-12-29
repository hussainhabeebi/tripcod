import type { Metadata } from "next";
import { Suspense } from "react";
import HolidaysBrowser from "./HolidaysBrowser";
import { holidayAlternates } from "./lib";

export const metadata: Metadata = {
  title: "Holiday Packages — Tripcod Travel Solutions",
  description: "Handpicked holiday packages with fixed departures, flexible dates and tailor-made trips. Clear prices, inclusions and cancellation terms.",
  openGraph: { title: "Holiday Packages — Tripcod", description: "Handpicked holiday packages with clear prices and inclusions." },
  alternates: holidayAlternates("/holidays", "en"),
};

export default function HolidaysPage() {
  return (
    <main className="tc-page hol-page">
      <section className="tc-page-hero hol-hero">
        <div className="home-shell">
          <div className="section-kicker light">Holiday packages</div>
          <h1>Trips planned end to end, priced up front.</h1>
          <p>Hotels, transfers, sightseeing and expert support in one booking. Pick a departure, choose your rooms and pay securely online.</p>
        </div>
      </section>
      <Suspense fallback={<div className="home-shell hol-shell"><div className="hol-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="hol-card hol-skeleton" aria-hidden="true" />)}</div></div>}>
        <HolidaysBrowser />
      </Suspense>
    </main>
  );
}
