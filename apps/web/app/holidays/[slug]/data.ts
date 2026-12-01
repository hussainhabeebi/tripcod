import { cache } from "react";
import { cookies } from "next/headers";
import { API, isPackageCurrency, type PackageCurrency, type PackageDetail } from "../lib";

async function fetchDetail(slug: string, currency: string): Promise<PackageDetail | null> {
  const res = await fetch(`${API}/api/packages/${encodeURIComponent(slug)}?currency=${currency}`, {
    headers: { "x-tenant-slug": "tripcod" },
    next: { revalidate: 60 },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Package request failed (${res.status})`);
  return res.json() as Promise<PackageDetail>;
}

// The visitor's saved currency if the package is priced in it, otherwise the first currency it has.
export const loadPackageDetail = cache(async (slug: string): Promise<PackageDetail | null> => {
  const jar = await cookies();
  const pref = jar.get("fp_cur")?.value;
  const currency: PackageCurrency = isPackageCurrency(pref) ? pref : "INR";
  const detail = await fetchDetail(slug, currency);
  if (!detail) return null;
  const alt = detail.availableCurrencies.find((c) => c !== currency && isPackageCurrency(c));
  if (!detail.availableCurrencies.includes(currency) && alt) return fetchDetail(slug, alt);
  return detail;
});
