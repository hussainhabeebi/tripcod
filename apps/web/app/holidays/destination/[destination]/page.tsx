import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import EnquiryForm from "../../EnquiryForm";
import { MiniCard } from "../../Recommendations";
import {
  API, destinationFromSlug, formatMoney, holidayAlternates, isLang, isPackageCurrency, langDir, titleCase, withLang,
  type PackageSummary, type SearchResponse,
} from "../../lib";

type Props = { params: Promise<{ destination: string }>; searchParams: Promise<{ lang?: string }> };

async function load(destination: string, lang: string): Promise<SearchResponse | null> {
  const jar = await cookies();
  const pref = jar.get("fp_cur")?.value;
  const currency = isPackageCurrency(pref) ? pref : "INR";
  const q = new URLSearchParams({ destination, currency, pageSize: "48", ...(lang !== "en" ? { lang } : {}) });
  const res = await fetch(`${API}/api/packages?${q}`, { headers: { "x-tenant-slug": "tripcod" }, next: { revalidate: 300 } }).catch(() => null);
  if (!res?.ok) return null;
  return res.json() as Promise<SearchResponse>;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { destination: slug } = await params;
  const { lang: raw } = await searchParams;
  const lang = isLang(raw) ? raw : "en";
  const name = destinationFromSlug(slug);
  const data = await load(name, lang);
  const prices = (data?.items ?? []).map((p) => p.fromPrice).filter((n): n is number => n != null);
  const from = prices.length ? ` from ${formatMoney(Math.min(...prices), data!.items[0].currency, true)} per person` : "";
  return {
    title: `${name} Holiday Packages${from ? ` ${from}` : ""} | Tripcod`,
    description: `${data?.total ?? 0} ${name} holiday packages with hotels, transfers and sightseeing${from}. Fixed departures and tailor-made trips, with clear inclusions and cancellation terms.`,
    alternates: holidayAlternates(`/holidays/destination/${slug}`, lang),
    robots: data && data.total > 0 ? undefined : { index: false },
  };
}

function faq(name: string, items: PackageSummary[]) {
  const nights = items.map((p) => p.nights);
  const prices = items.map((p) => p.fromPrice).filter((n): n is number => n != null);
  const qa: [string, string][] = [
    [`How many nights do ${name} packages last?`, nights.length ? `Our ${name} holidays run from ${Math.min(...nights)} to ${Math.max(...nights)} nights.` : `We tailor ${name} trips to the number of nights you want.`],
    [`How much does a ${name} holiday cost?`, prices.length ? `Packages start from ${formatMoney(Math.min(...prices), items[0].currency, true)} per person on twin sharing. The final price depends on dates, rooms and extras, and is confirmed before you pay.` : `Prices depend on your dates and group. Send an enquiry for a written quote.`],
    [`Are flights included?`, `Each package lists exactly what is included. If flights are not included, you can add them with Tripcod flight search.`],
    [`Can I pay a deposit?`, `Many packages let you reserve with a deposit and pay the balance before travel. The option is shown at checkout when it is available.`],
  ];
  return JSON.stringify({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: qa.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) }).replace(/</g, "\\u003c");
}

export default async function DestinationHolidaysPage({ params, searchParams }: Props) {
  const { destination: slug } = await params;
  const { lang: raw } = await searchParams;
  const lang = isLang(raw) ? raw : "en";
  if (!/^[\w-]{2,80}$/.test(slug)) notFound();
  const name = destinationFromSlug(slug);
  const data = await load(name, lang);
  const items = data?.items ?? [];
  const categories = [...new Set(items.map((p) => p.category))];

  return (
    <main className="tc-page hol-page" dir={langDir(lang)} lang={lang}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faq(name, items) }} />
      <section className="tc-page-hero hol-hero hol-hero-compact">
        <div className="home-shell">
          <div className="section-kicker light">Holiday packages</div>
          <h1>{name} holidays</h1>
          <p>{items.length ? `${items.length} handpicked ${name} ${items.length === 1 ? "package" : "packages"}${categories.length ? `: ${categories.slice(0, 3).map((c) => titleCase(c).toLowerCase()).join(", ")} and more` : ""}. Hotels, transfers and sightseeing in one booking, with clear prices and cancellation terms.` : `Tell us your dates and group, and our holiday team will plan your ${name} trip.`}</p>
        </div>
      </section>
      <div className="home-shell hol-shell">
        <nav className="hol-crumbs" aria-label="Breadcrumb"><a href={withLang("/holidays", lang)}>Holidays</a><span aria-hidden="true">›</span><span aria-current="page">{name}</span></nav>
        {items.length > 0 ? (
          <div className="hol-grid">{items.map((p) => <MiniCard key={p.id} pkg={p} lang={lang} />)}</div>
        ) : (
          <div className="hol-empty"><h2>No ready-made {name} packages right now</h2><p>Send us your plans and we&apos;ll build a tailor-made trip.</p></div>
        )}
        <section className="hol-enquiry-band" id="enquire" aria-labelledby="dest-enq">
          <div>
            <div className="section-kicker">Tailor-made {name}</div>
            <h2 id="dest-enq">Want something different?</h2>
            <p>Tell us your dates, hotels and budget. We reply with a tailored {name} itinerary within one working day.</p>
            <p><a className="text-link" href={withLang(`/holidays?ai=${encodeURIComponent(`${name} holiday`)}`, lang)}>Try smart search for {name} →</a></p>
          </div>
          <EnquiryForm />
        </section>
      </div>
    </main>
  );
}
