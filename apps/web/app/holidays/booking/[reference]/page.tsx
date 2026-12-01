import type { Metadata } from "next";
import { Suspense } from "react";
import BookingStatus from "./BookingStatus";

export const metadata: Metadata = { title: "Your holiday booking — Tripcod", robots: { index: false, follow: false } };

export default async function HolidayBookingPage({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  return (
    <main className="tc-page hol-page">
      <div className="home-shell hol-shell">
        <Suspense fallback={<div className="hol-panel hol-skeleton" style={{ height: 320 }} aria-hidden="true" />}>
          <BookingStatus reference={decodeURIComponent(reference)} />
        </Suspense>
      </div>
    </main>
  );
}
