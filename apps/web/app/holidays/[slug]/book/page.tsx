import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { loadPackageDetail } from "../data";
import BookFlow from "./BookFlow";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ departure?: string; date?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const pkg = await loadPackageDetail(slug).catch(() => null);
  return { title: pkg ? `Book ${pkg.title} — Tripcod Holidays` : "Book a holiday — Tripcod", robots: { index: false } };
}

export default async function BookPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const { departure, date } = await searchParams;
  const pkg = await loadPackageDetail(slug);
  if (!pkg) notFound();
  if (pkg.type === "CUSTOM_QUOTE" || !pkg.booking.bookable) redirect(`/holidays/${pkg.slug}`);
  return (
    <main className="tc-page hol-page">
      <div className="home-shell hol-shell">
        <nav className="hol-crumbs" aria-label="Breadcrumb"><a href="/holidays">Holidays</a><span aria-hidden="true">›</span><a href={`/holidays/${pkg.slug}`}>{pkg.title}</a><span aria-hidden="true">›</span><span aria-current="page">Book</span></nav>
        <BookFlow pkg={pkg} initialDeparture={departure ?? null} initialDate={date ?? null} />
      </div>
    </main>
  );
}
