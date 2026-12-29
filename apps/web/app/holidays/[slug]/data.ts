import { cache } from "react";
import { cookies } from "next/headers";
import { API, isLang, isPackageCurrency, type PackageCurrency, type PackageDetail } from "../lib";

async function fetchDetail(slug: string, currency: string, lang: string): Promise<PackageDetail | null> {
  const res = await fetch(`${API}/api/packages/${encodeURIComponent(slug)}?currency=${currency}${lang !== "en" ? `&lang=${lang}` : ""}`, {
    headers: { "x-tenant-slug": "tripcod" },
    next: { revalidate: 60 },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Package request failed (${res.status})`);
  return res.json() as Promise<PackageDetail>;
}

// The visitor's saved currency if the package is priced in it, otherwise the first currency it has.
export const loadPackageDetail = cache(async (slug: string, langParam?: string | null): Promise<PackageDetail | null> => {
  const lang = isLang(langParam) ? langParam : "en";
  const jar = await cookies();
  const pref = jar.get("fp_cur")?.value;
  const currency: PackageCurrency = isPackageCurrency(pref) ? pref : "INR";
  const detail = await fetchDetail(slug, currency, lang);
  if (!detail) return null;
  const alt = detail.availableCurrencies.find((c) => c !== currency && isPackageCurrency(c));
  if (!detail.availableCurrencies.includes(currency) && alt) return fetchDetail(slug, alt, lang);
  return detail;
});
