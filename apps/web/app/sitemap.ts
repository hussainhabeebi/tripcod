import type { MetadataRoute } from "next";
import { DESTINATIONS, destinationSlug } from "./lib/tripcod-content";
import { destinationSlug as holidayDestinationSlug } from "./holidays/lib";

const SITE_URL = "https://tripcod.com";
const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.tripcod.com";

// Published holiday packages and their destinations (fails soft: the static pages are always listed).
async function holidayEntries(): Promise<MetadataRoute.Sitemap> {
  try {
    const res = await fetch(`${API}/api/packages?pageSize=100`, { headers: { "x-tenant-slug": "tripcod" }, next: { revalidate: 3600 } });
    if (!res.ok) return [];
    const data = await res.json() as { items: { slug: string }[]; facets: { destinations: string[] } };
    return [
      ...data.items.map((p) => ({ url: `${SITE_URL}/holidays/${p.slug}`, changeFrequency: "weekly" as const, priority: 0.7 })),
      ...data.facets.destinations.map((d) => ({ url: `${SITE_URL}/holidays/destination/${holidayDestinationSlug(d)}`, changeFrequency: "weekly" as const, priority: 0.6 })),
    ];
  } catch { return []; }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = ["", "/about-us", "/services", "/insurance", "/travel-check", "/support", "/cancellations", "/privacy", "/terms", "/holidays", "/holidays/plan"];
  return [
    ...pages.map((path) => ({ url: `${SITE_URL}${path}`, changeFrequency: "weekly" as const, priority: path === "" ? 1 : path === "/holidays" ? 0.8 : 0.6 })),
    ...DESTINATIONS.map((d) => ({ url: `${SITE_URL}/destinations/${destinationSlug(d)}`, changeFrequency: "monthly" as const, priority: 0.5 })),
    ...(await holidayEntries()),
  ];
}
