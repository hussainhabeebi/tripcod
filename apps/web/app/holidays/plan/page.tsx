import type { Metadata } from "next";
import { Suspense } from "react";
import PlanForm from "./PlanForm";
import { holidayAlternates } from "../lib";

export const metadata: Metadata = {
  title: "Build my trip — Tripcod Holidays",
  description: "Tell us your budget, dates and interests. We match you with real holiday packages and live prices.",
  alternates: holidayAlternates("/holidays/plan", "en"),
};

export default function PlanPage() {
  return (
    <main className="tc-page hol-page">
      <section className="tc-page-hero hol-hero hol-hero-compact">
        <div className="home-shell">
          <div className="section-kicker light">Build my trip</div>
          <h1>Your trip, matched to real packages.</h1>
          <p>Share who is travelling, your budget and what you enjoy. We suggest up to three holidays with live prices you can book straight away.</p>
        </div>
      </section>
      <div className="home-shell hol-shell">
        <Suspense fallback={<div className="hol-panel hol-skeleton" style={{ height: 360 }} aria-hidden="true" />}>
          <PlanForm />
        </Suspense>
      </div>
    </main>
  );
}
