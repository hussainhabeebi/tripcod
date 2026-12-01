import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { loadPackageDetail } from "../data";
import BookFlow from "./BookFlow";
import { isLang, langDir, type RoomSelection } from "../../lib";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ departure?: string; date?: string; lang?: string; rooms?: string }> };

// ?rooms= from "Build my trip": validated here, priced by the server later.
function parseRooms(raw?: string): RoomSelection[] | null {
  if (!raw || raw.length > 2000) return null;
  try {
    const v = JSON.parse(raw) as RoomSelection[];
    const ok = Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every((r) => ["SINGLE", "TWIN", "TRIPLE"].includes(r.roomType)
      && [r.adults, r.childrenWithBed, r.childrenNoBed, r.infants].every((n) => Number.isInteger(n) && n >= 0 && n <= 3));
    return ok ? v.map((r) => ({ roomType: r.roomType, adults: r.adults, childrenWithBed: r.childrenWithBed, childrenNoBed: r.childrenNoBed, infants: r.infants })) : null;
  } catch { return null; }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const pkg = await loadPackageDetail(slug).catch(() => null);
  return { title: pkg ? `Book ${pkg.title} — Tripcod Holidays` : "Book a holiday — Tripcod", robots: { index: false } };
}

export default async function BookPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const { departure, date, lang: rawLang, rooms } = await searchParams;
  const lang = isLang(rawLang) ? rawLang : "en";
  const pkg = await loadPackageDetail(slug, lang);
  if (!pkg) notFound();
  if (pkg.type === "CUSTOM_QUOTE" || !pkg.booking.bookable) redirect(`/holidays/${pkg.slug}`);
  return (
    <main className="tc-page hol-page" dir={langDir(lang)} lang={lang}>
      <div className="home-shell hol-shell">
        <nav className="hol-crumbs" aria-label="Breadcrumb"><a href="/holidays">Holidays</a><span aria-hidden="true">›</span><a href={`/holidays/${pkg.slug}`}>{pkg.title}</a><span aria-hidden="true">›</span><span aria-current="page">Book</span></nav>
        <BookFlow pkg={pkg} initialDeparture={departure ?? null} initialDate={date ?? null} initialRooms={parseRooms(rooms)} lang={lang} />
      </div>
    </main>
  );
}
