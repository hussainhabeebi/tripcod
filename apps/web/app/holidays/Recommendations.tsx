"use client";

import { useEffect, useState } from "react";
import { formatMoney, holidayApi, imageUrl, readPackageCurrency, recentlyViewed, titleCase, withLang, type PackageSummary } from "./lib";

type Item = PackageSummary & { score?: number; why?: string; bookedTogether?: number };

export function MiniCard({ pkg, lang }: { pkg: Item; lang?: string | null }) {
  return (
    <a href={withLang(`/holidays/${pkg.slug}`, lang)} className="hol-mini">
      <div className="hol-mini-media">
        {pkg.heroImage
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={imageUrl(pkg.heroImage, 480)} alt={`${pkg.title}, ${pkg.destinations.join(", ")}`} width={480} height={300} loading="lazy" decoding="async" />
          : <div className="hol-card-placeholder" aria-hidden="true" />}
        <span className="hol-badge">{pkg.nights}N / {pkg.days}D</span>
      </div>
      <div className="hol-mini-body">
        <small>{titleCase(pkg.category)}{pkg.destinations.length ? ` · ${pkg.destinations.slice(0, 2).join(", ")}` : ""}</small>
        <strong>{pkg.title}</strong>
        {pkg.why && <span className="hol-why">{pkg.why}</span>}
        <span className="hol-mini-price">{pkg.fromPrice != null && pkg.type !== "CUSTOM_QUOTE" ? <>from <b>{formatMoney(pkg.fromPrice, pkg.currency, true)}</b> pp</> : "Quote on request"}</span>
      </div>
    </a>
  );
}

function Row({ title, items, lang, note }: { title: string; items: Item[]; lang?: string | null; note?: string }) {
  if (!items.length) return null;
  const id = `rec-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section className="hol-rec" aria-labelledby={id}>
      <div className="hol-rec-head"><h2 id={id}>{title}</h2>{note && <small className="hol-muted">{note}</small>}</div>
      <div className="hol-rec-row">{items.map((p) => <MiniCard key={p.id} pkg={p} lang={lang} />)}</div>
    </section>
  );
}

/** "Similar trips" and "Travellers also booked" for a package page. */
export function PackageRecommendations({ slug, lang }: { slug: string; lang?: string | null }) {
  const [similar, setSimilar] = useState<Item[]>([]);
  const [also, setAlso] = useState<{ source: string; items: Item[] } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams({ currency: readPackageCurrency(), ...(lang && lang !== "en" ? { lang } : {}) });
    holidayApi<{ items: Item[] }>(`/ai/similar/${encodeURIComponent(slug)}?${q}`).then((r) => setSimilar(r.items ?? [])).catch(() => {});
    holidayApi<{ source: string; items: Item[] }>(`/ai/also-booked/${encodeURIComponent(slug)}?${q}`).then(setAlso).catch(() => {});
  }, [slug, lang]);
  const similarIds = new Set(similar.map((s) => s.id));
  const alsoItems = also?.source === "ALSO_BOOKED" ? also.items : [];
  return (
    <>
      <Row title="Similar trips" items={similar} lang={lang} />
      <Row title="Travellers also booked" items={alsoItems.filter((i) => !similarIds.has(i.id))} lang={lang} />
    </>
  );
}

/** "Picked for you" on /holidays, from packages viewed in this browser. */
export function PickedForYou({ lang }: { lang?: string | null }) {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const viewed = recentlyViewed();
    if (!viewed.length) return;
    const q = new URLSearchParams({ viewed: viewed.join(","), currency: readPackageCurrency(), ...(lang && lang !== "en" ? { lang } : {}) });
    holidayApi<{ items: Item[] }>(`/ai/recommend?${q}`).then((r) => setItems(r.items ?? [])).catch(() => {});
  }, [lang]);
  return <Row title="Picked for you" items={items} lang={lang} note="Based on holidays you looked at" />;
}
