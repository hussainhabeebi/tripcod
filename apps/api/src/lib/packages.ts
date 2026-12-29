// Tour packages: pricing (server is the only source of truth for totals),
// seat holds on fixed departures, Nomod / agent-wallet payments, cancellations
// with tiered refunds, customer emails, partner webhooks and the cron sweep.
//
// The Neon HTTP driver has no interactive transactions, so every seat change is
// a single conditional UPDATE (never read-then-write).

import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "@tripcod/db";
import {
  tourPackages, packageItineraryDays, packageDepartures, packagePrices, packageAddons,
  packageBookings, packagePayments, packageReviews, webhookConfigs,
  packagePromoCodes, packageAffiliates,
  type CancellationTier, type PackageQuoteLine, type PackageRoomSelection, type PackageTraveller, type RoomType,
} from "@tripcod/db/schema";
import { aiHooks } from "./package-ai-hooks.js";
import { opsHooks } from "./package-ops-hooks.js";
import type { Env } from "../types.js";
import { emailLayout, sendMail } from "./email.js";

export const HOLD_MINUTES = 30;
export const CURRENCIES = ["INR", "AED", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];
export const ROOM_TYPES = ["SINGLE", "TWIN", "TRIPLE"] as const;
export const SITE_URL = "https://tripcod.com";

export class PackageError extends Error {
  constructor(public code: string, message: string, public status: 400 | 403 | 404 | 409 | 410 | 422 | 502 | 503 = 422) { super(message); }
}

type PackageRow = typeof tourPackages.$inferSelect;
type DepartureRow = typeof packageDepartures.$inferSelect;
type PriceRow = typeof packagePrices.$inferSelect;
type AddonRow = typeof packageAddons.$inferSelect;
export type PackageBookingRow = typeof packageBookings.$inferSelect;

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const todayIso = () => new Date().toISOString().slice(0, 10);
export function addDays(iso: string, days: number) {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}
export function daysUntil(iso: string) {
  return Math.round((new Date(`${iso}T00:00:00Z`).getTime() - new Date(`${todayIso()}T00:00:00Z`).getTime()) / 86_400_000);
}

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "package";
}

export function newReference() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(7));
  return `TCP-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}
export function newAccessToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Loading ──────────────────────────────────────────────────────────────────

export type Audience = "B2C" | "B2B" | "API" | "ADMIN";

export function visibleTo(audience: Audience) {
  return audience === "B2C" ? eq(tourPackages.b2cVisible, true)
    : audience === "B2B" ? eq(tourPackages.b2bVisible, true)
      : audience === "API" ? eq(tourPackages.apiVisible, true)
        : sql`true`;
}

export async function loadPackage(db: Db, tenantId: string, idOrSlug: string, audience: Audience) {
  const where = and(
    eq(tourPackages.tenantId, tenantId),
    sql`(${tourPackages.slug} = ${idOrSlug} OR ${tourPackages.id} = ${idOrSlug})`,
    audience === "ADMIN" ? sql`true` : eq(tourPackages.status, "PUBLISHED"),
    visibleTo(audience),
  );
  const [pkg] = await db.select().from(tourPackages).where(where).limit(1);
  if (!pkg) throw new PackageError("PACKAGE_NOT_FOUND", "Package not found", 404);
  const [days, departures, prices, addons] = await Promise.all([
    db.select().from(packageItineraryDays).where(eq(packageItineraryDays.packageId, pkg.id)).orderBy(asc(packageItineraryDays.dayNumber)),
    db.select().from(packageDepartures).where(eq(packageDepartures.packageId, pkg.id)).orderBy(asc(packageDepartures.startDate)),
    db.select().from(packagePrices).where(eq(packagePrices.packageId, pkg.id)),
    db.select().from(packageAddons).where(eq(packageAddons.packageId, pkg.id)).orderBy(asc(packageAddons.sortOrder)),
  ]);
  return { pkg, days, departures, prices, addons };
}
export type LoadedPackage = Awaited<ReturnType<typeof loadPackage>>;

export function seatsLeft(d: Pick<DepartureRow, "seatsTotal" | "seatsSold" | "seatsHeld">) {
  return Math.max(0, d.seatsTotal - d.seatsSold - d.seatsHeld);
}

export function departureView(d: DepartureRow, pkg: Pick<PackageRow, "minPax">) {
  const left = seatsLeft(d);
  const past = d.startDate < todayIso();
  const availability = d.status !== "OPEN" || past ? "CLOSED" : left <= 0 ? "SOLD_OUT" : left <= Math.max(4, pkg.minPax) ? "FEW_LEFT" : "AVAILABLE";
  return {
    id: d.id, startDate: d.startDate, endDate: d.endDate, seatsLeft: left, availability,
    priceAdjustmentPercent: num(d.priceAdjustmentPercent), note: d.note,
  };
}

function priceView(p: PriceRow) {
  return {
    currency: p.currency, roomType: p.roomType, adult: num(p.adultPrice), childWithBed: num(p.childWithBedPrice),
    childNoBed: num(p.childNoBedPrice), infant: num(p.infantPrice),
  };
}

// Lowest adult price per person (twin share preferred) in a currency.
export function fromPrice(prices: PriceRow[], currency: string) {
  const rows = prices.filter((p) => p.currency === currency);
  const twin = rows.find((p) => p.roomType === "TWIN");
  if (twin) return num(twin.adultPrice);
  const all = rows.map((p) => num(p.adultPrice)).filter((n) => n > 0);
  return all.length ? Math.min(...all) : null;
}

export function translate(pkg: PackageRow, lang?: string | null) {
  const t = lang && lang !== "en" ? pkg.translations?.[lang] : undefined;
  return {
    title: t?.title || pkg.title, subtitle: t?.subtitle || pkg.subtitle, overview: t?.overview || pkg.overview,
    highlights: t?.highlights?.length ? t.highlights : pkg.highlights,
    inclusions: t?.inclusions?.length ? t.inclusions : pkg.inclusions,
    exclusions: t?.exclusions?.length ? t.exclusions : pkg.exclusions,
  };
}

export function summaryView(pkg: PackageRow, opts: { currency: string; lang?: string | null; prices?: PriceRow[]; rating?: { avg: number; count: number } | null; nextDeparture?: string | null }) {
  const tr = translate(pkg, opts.lang);
  const price = opts.prices ? fromPrice(opts.prices, opts.currency) : (pkg.baseCurrency === opts.currency && pkg.fromPrice ? num(pkg.fromPrice) : null);
  return {
    id: pkg.id, slug: pkg.slug, type: pkg.type, category: pkg.category,
    title: tr.title, subtitle: tr.subtitle, destinations: pkg.destinations, countryCodes: pkg.countryCodes,
    departureCity: pkg.departureCity, nights: pkg.nights, days: pkg.days, heroImage: pkg.heroImage,
    highlights: tr.highlights.slice(0, 4), featured: pkg.featured,
    fromPrice: price, currency: opts.currency, priceBasis: "per person, twin sharing",
    rating: opts.rating ?? null, nextDeparture: opts.nextDeparture ?? null,
  };
}

export function detailView(loaded: LoadedPackage, opts: { currency: string; lang?: string | null; audience: Audience; reviews?: { avg: number; count: number; items: unknown[] } }) {
  const { pkg, days, departures, prices, addons } = loaded;
  const tr = translate(pkg, opts.lang);
  const currencies = [...new Set(prices.map((p) => p.currency))];
  return {
    ...summaryView(pkg, { currency: opts.currency, lang: opts.lang, prices, rating: opts.reviews ? { avg: opts.reviews.avg, count: opts.reviews.count } : null }),
    overview: tr.overview, highlights: tr.highlights, inclusions: tr.inclusions, exclusions: tr.exclusions,
    terms: pkg.terms, cancellationPolicy: pkg.cancellationPolicy, gallery: pkg.gallery, mapPoints: pkg.mapPoints,
    seoTitle: pkg.seoTitle, seoDescription: pkg.seoDescription,
    availableCurrencies: currencies, taxPercent: num(pkg.taxPercent),
    payment: {
      allowDeposit: pkg.allowDeposit, depositType: pkg.depositType, depositValue: num(pkg.depositValue), balanceDueDays: pkg.balanceDueDays,
    },
    booking: {
      bookable: pkg.type !== "CUSTOM_QUOTE" && currencies.length > 0,
      minAdvanceDays: pkg.minAdvanceDays, minPax: pkg.minPax, maxPax: pkg.maxPax,
    },
    ...(opts.audience === "B2B" ? { agentCommissionPercent: num(pkg.agentCommissionPercent) } : {}),
    taxMode: pkg.taxMode, tcsApplicable: pkg.tcsApplicable, tcsPercent: num(pkg.tcsPercent),
    hotelTiers: (pkg.hotelTiers ?? []).filter((t) => t.supplements?.[opts.currency as Currency] != null)
      .map((t) => ({ code: t.code, name: t.name, description: t.description ?? null, supplementPerPerson: num(t.supplements[opts.currency as Currency]) })),
    visa: { rules: pkg.visaRules ?? [], defaultNote: pkg.visaDefaultNote },
    offers: (pkg.pricingRules ?? []).filter((r) => r.percent < 0).map((r) =>
      r.type === "EARLY_BIRD" ? `Save ${-r.percent}% when you book ${r.minDaysBefore}+ days before travel`
        : r.type === "GROUP" ? `Save ${-r.percent}% for groups of ${r.minPax}+`
          : r.type === "LAST_MINUTE" ? `Last-minute deal: ${-r.percent}% off within ${r.maxDaysBefore} days of travel`
            : `${-r.percent}% off`),
    aiReviewSummary: pkg.aiReviewSummary ?? null,
    itinerary: days.map((d) => ({
      day: d.dayNumber, title: d.title, description: d.description, meals: d.meals, hotelName: d.hotelName,
      hotelStars: d.hotelStars, activities: d.activities, image: d.image,
    })),
    departures: departures.filter((d) => d.startDate >= todayIso() && d.status === "OPEN").map((d) => departureView(d, pkg)),
    prices: prices.filter((p) => p.currency === opts.currency).map(priceView),
    addons: addons.filter((a) => a.isActive).map((a) => ({
      id: a.id, name: a.name, description: a.description, pricing: a.pricing, price: a.prices?.[opts.currency as Currency] ?? null,
    })),
    reviews: opts.reviews?.items ?? [],
  };
}

export async function reviewStats(db: Db, packageIds: string[]) {
  if (!packageIds.length) return new Map<string, { avg: number; count: number }>();
  const rows = await db.select({ id: packageReviews.packageId, avg: sql<number>`avg(${packageReviews.rating})::float`, count: sql<number>`count(*)::int` })
    .from(packageReviews).where(and(inArray(packageReviews.packageId, packageIds), eq(packageReviews.status, "APPROVED")))
    .groupBy(packageReviews.packageId);
  return new Map(rows.map((r) => [r.id, { avg: round2(r.avg), count: r.count }]));
}

export async function approvedReviews(db: Db, packageId: string) {
  const items = await db.select({ id: packageReviews.id, authorName: packageReviews.authorName, rating: packageReviews.rating, title: packageReviews.title, body: packageReviews.body, verified: packageReviews.verified, createdAt: packageReviews.createdAt })
    .from(packageReviews).where(and(eq(packageReviews.packageId, packageId), eq(packageReviews.status, "APPROVED")))
    .orderBy(desc(packageReviews.createdAt)).limit(30);
  const count = items.length;
  const avg = count ? round2(items.reduce((s, r) => s + r.rating, 0) / count) : 0;
  return { avg, count, items };
}

// ── Search (public site, portal and partner API share it) ────────────────────

export interface SearchFilters {
  q?: string; destination?: string; category?: string; month?: string;   // month = YYYY-MM
  minNights?: number; maxNights?: number; minPrice?: number; maxPrice?: number;
  currency: string; lang?: string | null; featured?: boolean; sort?: "recommended" | "price_asc" | "price_desc" | "duration";
  page?: number; pageSize?: number;
}

export async function searchPackages(db: Db, tenantId: string, audience: Audience, f: SearchFilters) {
  const conds = [eq(tourPackages.tenantId, tenantId), eq(tourPackages.status, "PUBLISHED"), visibleTo(audience)];
  if (f.q) {
    const like = `%${f.q.toLowerCase().slice(0, 80)}%`;
    conds.push(sql`(lower(${tourPackages.title}) LIKE ${like} OR lower(${tourPackages.destinations}::text) LIKE ${like} OR lower(coalesce(${tourPackages.subtitle}, '')) LIKE ${like})`);
  }
  if (f.destination) conds.push(sql`lower(${tourPackages.destinations}::text) LIKE ${`%${f.destination.toLowerCase().slice(0, 60)}%`}`);
  if (f.category) conds.push(eq(tourPackages.category, f.category.toUpperCase()));
  if (f.minNights) conds.push(gte(tourPackages.nights, f.minNights));
  if (f.maxNights) conds.push(lte(tourPackages.nights, f.maxNights));
  if (f.featured) conds.push(eq(tourPackages.featured, true));
  if (f.month && /^\d{4}-\d{2}$/.test(f.month)) {
    // Fixed departures need an open date in that month; flexible packages are always available.
    conds.push(sql`(${tourPackages.type} <> 'FIXED_DEPARTURE' OR EXISTS (
      SELECT 1 FROM package_departures d WHERE d.package_id = ${tourPackages.id} AND d.status = 'OPEN'
        AND to_char(d.start_date, 'YYYY-MM') = ${f.month} AND d.start_date >= current_date
        AND d.seats_total - d.seats_sold - d.seats_held > 0))`);
  }
  const pkgs = await db.select().from(tourPackages).where(and(...conds))
    .orderBy(desc(tourPackages.featured), asc(tourPackages.sortOrder), desc(tourPackages.publishedAt)).limit(500);
  const ids = pkgs.map((p) => p.id);
  const [prices, ratings, nextDeps] = await Promise.all([
    ids.length ? db.select().from(packagePrices).where(inArray(packagePrices.packageId, ids)) : Promise.resolve([] as PriceRow[]),
    reviewStats(db, ids),
    ids.length ? db.select({ packageId: packageDepartures.packageId, next: sql<string>`min(${packageDepartures.startDate})::text` }).from(packageDepartures)
      .where(and(inArray(packageDepartures.packageId, ids), eq(packageDepartures.status, "OPEN"), sql`${packageDepartures.startDate} >= current_date`,
        sql`${packageDepartures.seatsTotal} - ${packageDepartures.seatsSold} - ${packageDepartures.seatsHeld} > 0`))
      .groupBy(packageDepartures.packageId) : Promise.resolve([] as { packageId: string; next: string }[]),
  ]);
  const byPkg = new Map<string, PriceRow[]>();
  for (const p of prices) byPkg.set(p.packageId, [...(byPkg.get(p.packageId) ?? []), p]);
  const nextBy = new Map(nextDeps.map((d) => [d.packageId, d.next]));

  let items = pkgs
    .map((p) => summaryView(p, { currency: f.currency, lang: f.lang, prices: byPkg.get(p.id) ?? [], rating: ratings.get(p.id) ?? null, nextDeparture: nextBy.get(p.id) ?? null }))
    // Fixed departures with nothing left to sell drop out of search.
    .filter((s) => s.type !== "FIXED_DEPARTURE" || s.nextDeparture)
    // A package must be priced in the requested currency unless it is quote-only.
    .filter((s) => s.type === "CUSTOM_QUOTE" || s.fromPrice !== null);
  if (f.minPrice != null) items = items.filter((s) => s.fromPrice !== null && s.fromPrice >= f.minPrice!);
  if (f.maxPrice != null) items = items.filter((s) => s.fromPrice !== null && s.fromPrice <= f.maxPrice!);
  if (f.sort === "price_asc") items.sort((a, b) => (a.fromPrice ?? Infinity) - (b.fromPrice ?? Infinity));
  if (f.sort === "price_desc") items.sort((a, b) => (b.fromPrice ?? -1) - (a.fromPrice ?? -1));
  if (f.sort === "duration") items.sort((a, b) => a.nights - b.nights);

  const pageSize = Math.min(Math.max(f.pageSize ?? 24, 1), 100);
  const page = Math.max(f.page ?? 1, 1);
  const categories = [...new Set(pkgs.map((p) => p.category))].sort();
  const destinations = [...new Set(pkgs.flatMap((p) => p.destinations))].sort();
  return { total: items.length, page, pageSize, items: items.slice((page - 1) * pageSize, page * pageSize), facets: { categories, destinations } };
}

// ── Quote ────────────────────────────────────────────────────────────────────

export interface QuoteInput {
  currency: string;
  departureId?: string | null;
  travelDate?: string | null;            // FLEXIBLE packages
  rooms: PackageRoomSelection[];
  addons?: { addonId: string; quantity?: number }[];
  paymentPlan?: "FULL" | "DEPOSIT";
  promoCode?: string | null;
  hotelTier?: string | null;             // code from the package's hotelTiers (upgrade)
}

export type PromoRow = typeof packagePromoCodes.$inferSelect;

export interface Quote {
  packageId: string; packageTitle: string; currency: Currency;
  departureId: string | null; travelDate: string; returnDate: string;
  rooms: PackageRoomSelection[]; paxCount: number; travellerCounts: { adults: number; children: number; infants: number };
  lines: PackageQuoteLine[]; addons: { addonId: string; name: string; quantity: number; amount: number }[];
  subtotal: number; tax: number; total: number;
  paymentPlan: "FULL" | "DEPOSIT"; depositAmount: number; dueNow: number; balanceDueDate: string | null;
  agentCommission: number; agentNetAmount: number;
  cancellationPolicy: CancellationTier[];
  discountAmount: number; promoCode: string | null; hotelTier: string | null; tcsAmount: number;
  appliedRules: string[];
}

function validateRoom(r: PackageRoomSelection, i: number) {
  const n = `Room ${i + 1}`;
  const ints = [r.adults, r.childrenWithBed, r.childrenNoBed, r.infants];
  if (ints.some((v) => !Number.isInteger(v) || v < 0)) throw new PackageError("ROOM_INVALID", `${n}: traveller counts must be whole numbers`, 400);
  if (r.adults < 1) throw new PackageError("ROOM_INVALID", `${n}: at least one adult per room`, 400);
  const beds = r.adults + r.childrenWithBed;
  const need = r.roomType === "SINGLE" ? 1 : r.roomType === "TWIN" ? 2 : 3;
  if (beds !== need) throw new PackageError("ROOM_INVALID", `${n}: a ${r.roomType.toLowerCase()} room takes ${need} ${need === 1 ? "person" : "people"} in beds (adults + children with bed)`, 400);
  if (r.childrenNoBed > 2 || r.infants > 2) throw new PackageError("ROOM_INVALID", `${n}: at most 2 children without bed and 2 infants`, 400);
}

// Looks up a promo code (case-insensitive). Validity rules are checked in buildQuote.
export async function resolvePromo(db: Db, tenantId: string, code: string | null | undefined): Promise<PromoRow | null> {
  const c = (code ?? "").trim().toUpperCase();
  if (!c) return null;
  if (!/^[A-Z0-9_-]{2,40}$/.test(c)) throw new PackageError("PROMO_INVALID", "This promo code is not valid", 400);
  const [row] = await db.select().from(packagePromoCodes).where(and(eq(packagePromoCodes.tenantId, tenantId), eq(packagePromoCodes.code, c))).limit(1);
  if (!row) throw new PackageError("PROMO_INVALID", "This promo code is not valid", 400);
  return row;
}

// Quote with the promo code looked up first (all routes use this).
export async function quoteFor(db: Db, tenantId: string, loaded: LoadedPackage, input: QuoteInput, opts: { agentCommission?: boolean } = {}) {
  const promo = await resolvePromo(db, tenantId, input.promoCode);
  return buildQuote(loaded, input, { ...opts, promo });
}

// Dynamic pricing: the best early-bird, any last-minute, low-seat and the largest group rule that apply.
export function applicableRules(pkg: Pick<LoadedPackage["pkg"], "pricingRules">, ctx: { daysBefore: number; seatsLeft: number | null; pax: number }) {
  const rules = Array.isArray(pkg.pricingRules) ? pkg.pricingRules : [];
  const out: { label: string; percent: number }[] = [];
  const early = rules.filter((r) => r.type === "EARLY_BIRD" && ctx.daysBefore >= r.minDaysBefore).sort((a, b) => a.percent - b.percent)[0];
  if (early) out.push({ label: `Early-bird (${early.percent}%)`, percent: early.percent });
  const late = rules.filter((r) => r.type === "LAST_MINUTE" && ctx.daysBefore <= r.maxDaysBefore).sort((a, b) => a.percent - b.percent)[0];
  if (late) out.push({ label: `Last-minute (${late.percent}%)`, percent: late.percent });
  if (ctx.seatsLeft !== null) {
    const low = rules.filter((r) => r.type === "LOW_SEATS" && ctx.seatsLeft! <= r.maxSeatsLeft).sort((a, b) => b.percent - a.percent)[0];
    if (low) out.push({ label: `High demand (${low.percent > 0 ? "+" : ""}${low.percent}%)`, percent: low.percent });
  }
  const group = rules.filter((r) => r.type === "GROUP" && ctx.pax >= r.minPax).sort((a, b) => (b as { minPax: number }).minPax - (a as { minPax: number }).minPax)[0];
  if (group) out.push({ label: `Group of ${(group as { minPax: number }).minPax}+ (${group.percent}%)`, percent: group.percent });
  return out.filter((r) => Number.isFinite(r.percent) && r.percent !== 0 && r.percent >= -90 && r.percent <= 200);
}

export function promoProblem(promo: PromoRow, ctx: { packageId: string; currency: string; pax: number; amount: number; today?: string }) {
  const today = ctx.today ?? todayIso();
  if (!promo.isActive) return "This promo code is no longer active";
  if (promo.validFrom && today < promo.validFrom) return "This promo code is not active yet";
  if (promo.validTo && today > promo.validTo) return "This promo code has expired";
  if (promo.maxUses != null && promo.usedCount >= promo.maxUses) return "This promo code has been fully used";
  if (promo.packageIds?.length && !promo.packageIds.includes(ctx.packageId)) return "This promo code does not apply to this package";
  if (ctx.pax < promo.minPax) return `This promo code needs at least ${promo.minPax} travellers`;
  if (num(promo.minAmount) > 0 && ctx.amount < num(promo.minAmount)) return `This promo code needs a booking of at least ${num(promo.minAmount)}`;
  if (promo.discountType === "FIXED" && promo.currency && promo.currency !== ctx.currency) return `This promo code only works for ${promo.currency} bookings`;
  return null;
}

export function costFor(pkg: Pick<LoadedPackage["pkg"], "costs">, currency: string, pax: number) {
  const c = pkg.costs?.[currency as Currency];
  if (!c) return 0;
  return round2(num(c.perPerson) * pax + num(c.perBooking));
}

export function buildQuote(loaded: LoadedPackage, input: QuoteInput, opts: { agentCommission?: boolean; promo?: PromoRow | null } = {}): Quote {
  const { pkg, departures, prices, addons } = loaded;
  if (pkg.type === "CUSTOM_QUOTE") throw new PackageError("PACKAGE_QUOTE_ONLY", "This package is quoted on request. Send an enquiry instead.", 422);
  const currency = input.currency.toUpperCase() as Currency;
  if (!CURRENCIES.includes(currency)) throw new PackageError("CURRENCY_UNSUPPORTED", "Currency must be INR, AED or USD", 400);
  if (!input.rooms?.length || input.rooms.length > 10) throw new PackageError("ROOMS_REQUIRED", "Choose between 1 and 10 rooms", 400);
  input.rooms.forEach(validateRoom);

  const adults = input.rooms.reduce((s, r) => s + r.adults, 0);
  const children = input.rooms.reduce((s, r) => s + r.childrenWithBed + r.childrenNoBed, 0);
  const infants = input.rooms.reduce((s, r) => s + r.infants, 0);
  const paxCount = adults + children;
  if (paxCount < pkg.minPax) throw new PackageError("PAX_TOO_FEW", `This package needs at least ${pkg.minPax} travellers`, 400);
  if (paxCount > pkg.maxPax) throw new PackageError("PAX_TOO_MANY", `At most ${pkg.maxPax} travellers per booking. Send an enquiry for larger groups.`, 400);

  let travelDate: string; let returnDate: string; let departureId: string | null = null; let adjust = 0; let seatsLeftNow: number | null = null;
  if (pkg.type === "FIXED_DEPARTURE") {
    const dep = departures.find((d) => d.id === input.departureId);
    if (!dep) throw new PackageError("DEPARTURE_REQUIRED", "Choose a departure date", 400);
    const view = departureView(dep, pkg);
    if (view.availability === "CLOSED") throw new PackageError("DEPARTURE_CLOSED", "This departure is no longer open for booking", 409);
    if (view.seatsLeft < paxCount) throw new PackageError("DEPARTURE_SOLD_OUT", view.seatsLeft ? `Only ${view.seatsLeft} seats left on this date` : "This departure is sold out", 409);
    travelDate = dep.startDate; returnDate = dep.endDate; departureId = dep.id; adjust = num(dep.priceAdjustmentPercent); seatsLeftNow = view.seatsLeft;
  } else {
    const d = input.travelDate ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new PackageError("TRAVEL_DATE_REQUIRED", "Choose a travel date", 400);
    if (daysUntil(d) < pkg.minAdvanceDays) throw new PackageError("TRAVEL_DATE_TOO_SOON", `Book at least ${pkg.minAdvanceDays} days before travel`, 400);
    if (daysUntil(d) > 540) throw new PackageError("TRAVEL_DATE_TOO_FAR", "Travel date is too far ahead", 400);
    travelDate = d; returnDate = addDays(d, Math.max(pkg.days - 1, pkg.nights));
  }

  const factor = 1 + adjust / 100;
  const lines: PackageQuoteLine[] = [];
  const add = (label: string, quantity: number, unit: number, kind: PackageQuoteLine["kind"] = "BASE") => {
    if (quantity <= 0) return;
    const unitPrice = round2(unit * factor);
    lines.push({ label, quantity, unitPrice, amount: round2(unitPrice * quantity), kind });
  };
  const roomLabel: Record<RoomType, string> = { SINGLE: "single room", TWIN: "twin sharing", TRIPLE: "triple sharing" };
  for (const rt of ROOM_TYPES) {
    const inType = input.rooms.filter((r) => r.roomType === rt);
    if (!inType.length) continue;
    const p = prices.find((x) => x.currency === currency && x.roomType === rt);
    if (!p) throw new PackageError("PRICE_UNAVAILABLE", `${roomLabel[rt]} is not available in ${currency} for this package`, 422);
    const sum = (k: keyof PackageRoomSelection) => inType.reduce((s, r) => s + Number(r[k]), 0);
    add(`Adult, ${roomLabel[rt]}`, sum("adults"), num(p.adultPrice));
    add(`Child with bed, ${roomLabel[rt]}`, sum("childrenWithBed"), num(p.childWithBedPrice));
    add(`Child without bed, ${roomLabel[rt]}`, sum("childrenNoBed"), num(p.childNoBedPrice));
    add(`Infant, ${roomLabel[rt]}`, sum("infants"), num(p.infantPrice));
  }

  // Dynamic pricing rules on the package price (not on add-ons).
  const baseSum = round2(lines.reduce((s, l) => s + l.amount, 0));
  const rules = applicableRules(pkg, { daysBefore: daysUntil(travelDate), seatsLeft: seatsLeftNow, pax: paxCount });
  for (const r of rules) {
    const amount = round2(baseSum * r.percent / 100);
    if (amount !== 0) lines.push({ label: r.label, quantity: 1, unitPrice: amount, amount, kind: "ADJUSTMENT" });
  }

  // Hotel category upgrade (per person, infants free).
  let hotelTier: string | null = null;
  if (input.hotelTier) {
    const tier = (pkg.hotelTiers ?? []).find((t) => t.code === input.hotelTier);
    if (!tier) throw new PackageError("HOTEL_TIER_INVALID", "That hotel option is not available", 400);
    const unit = tier.supplements?.[currency];
    if (unit == null) throw new PackageError("HOTEL_TIER_PRICE_UNAVAILABLE", `${tier.name} is not available in ${currency}`, 422);
    if (num(unit) !== 0) lines.push({ label: `Hotel upgrade: ${tier.name}`, quantity: paxCount, unitPrice: num(unit), amount: round2(num(unit) * paxCount), kind: "UPGRADE" });
    hotelTier = tier.code;
  }

  const chosenAddons: Quote["addons"] = [];
  for (const sel of input.addons ?? []) {
    const a = addons.find((x) => x.id === sel.addonId && x.isActive);
    if (!a) throw new PackageError("ADDON_INVALID", "An add-on you chose is no longer available", 400);
    const unit = a.prices?.[currency];
    if (unit == null) throw new PackageError("ADDON_PRICE_UNAVAILABLE", `${a.name} is not available in ${currency}`, 422);
    const quantity = a.pricing === "PER_PERSON" ? paxCount : Math.min(Math.max(Math.floor(sel.quantity ?? 1), 1), 20);
    const amount = round2(num(unit) * quantity);
    lines.push({ label: a.name, quantity, unitPrice: num(unit), amount, kind: "ADDON" });
    chosenAddons.push({ addonId: a.id, name: a.name, quantity, amount });
  }

  // Promo code on the pre-tax amount.
  let discountAmount = 0; let promoCode: string | null = null;
  const preDiscount = round2(lines.reduce((s, l) => s + l.amount, 0));
  if (opts.promo) {
    const problem = promoProblem(opts.promo, { packageId: pkg.id, currency, pax: paxCount, amount: preDiscount });
    if (problem) throw new PackageError("PROMO_INVALID", problem, 400);
    const raw = opts.promo.discountType === "PERCENT" ? preDiscount * Math.min(num(opts.promo.value), 100) / 100 : num(opts.promo.value);
    discountAmount = round2(Math.min(Math.max(raw, 0), preDiscount));
    promoCode = opts.promo.code;
    if (discountAmount > 0) lines.push({ label: `Promo ${opts.promo.code}`, quantity: 1, unitPrice: -discountAmount, amount: -discountAmount, kind: "DISCOUNT" });
  }

  const subtotal = round2(preDiscount - discountAmount);
  const taxLabel = pkg.taxMode === "GST_INDIA" ? "GST" : pkg.taxMode === "VAT_UAE" ? "VAT" : "Taxes";
  const tax = round2(subtotal * num(pkg.taxPercent) / 100);
  if (tax > 0) lines.push({ label: `${taxLabel} (${num(pkg.taxPercent)}%)`, quantity: 1, unitPrice: tax, amount: tax, kind: "TAX" });
  // India: TCS is collected on overseas tour packages and can be claimed back against income tax.
  const tcsAmount = pkg.tcsApplicable && currency === "INR" ? round2((subtotal + tax) * num(pkg.tcsPercent) / 100) : 0;
  if (tcsAmount > 0) lines.push({ label: `TCS (${num(pkg.tcsPercent)}%, claimable in your tax return)`, quantity: 1, unitPrice: tcsAmount, amount: tcsAmount, kind: "TAX" });
  const total = round2(subtotal + tax + tcsAmount);
  if (!(total > 0)) throw new PackageError("PRICE_UNAVAILABLE", "This package has no price for the selection", 422);

  const agentCommission = opts.agentCommission ? round2(subtotal * num(pkg.agentCommissionPercent) / 100) : 0;
  const payable = round2(total - agentCommission);

  // A deposit is only possible when the balance can still fall due before travel.
  let paymentPlan: "FULL" | "DEPOSIT" = "FULL"; let depositAmount = 0; let balanceDueDate: string | null = null;
  if (input.paymentPlan === "DEPOSIT") {
    if (!pkg.allowDeposit) throw new PackageError("DEPOSIT_NOT_ALLOWED", "This package must be paid in full", 400);
    if (daysUntil(travelDate) <= pkg.balanceDueDays) throw new PackageError("DEPOSIT_TOO_LATE", `Travel is within ${pkg.balanceDueDays} days, so full payment is required`, 400);
    const raw = pkg.depositType === "PERCENT" ? payable * num(pkg.depositValue) / 100 : num(pkg.depositValue) * paxCount;
    depositAmount = round2(Math.min(Math.max(raw, 0), payable));
    if (depositAmount > 0 && depositAmount < payable) {
      paymentPlan = "DEPOSIT"; balanceDueDate = addDays(travelDate, -pkg.balanceDueDays);
    } else depositAmount = 0;
  }

  return {
    packageId: pkg.id, packageTitle: pkg.title, currency, departureId, travelDate, returnDate,
    rooms: input.rooms, paxCount, travellerCounts: { adults, children, infants },
    lines, addons: chosenAddons, subtotal, tax, total,
    paymentPlan, depositAmount, dueNow: paymentPlan === "DEPOSIT" ? depositAmount : payable, balanceDueDate,
    agentCommission, agentNetAmount: payable, cancellationPolicy: pkg.cancellationPolicy,
    discountAmount, promoCode, hotelTier, tcsAmount, appliedRules: rules.map((r) => r.label),
  };
}

// ── Seat holds ───────────────────────────────────────────────────────────────

// Bookings whose hold ran out give their seats back. Cheap enough to run before
// every hold and from the cron.
export async function expireHolds(db: Db, departureId?: string) {
  const scope = departureId ? sql`AND departure_id = ${departureId}` : sql``;
  await db.execute(sql`
    WITH expired AS (
      UPDATE package_bookings SET status = 'EXPIRED', updated_at = now()
      WHERE status = 'HELD' AND hold_expires_at < now() ${scope}
      RETURNING departure_id, seats_held
    ), totals AS (
      SELECT departure_id, sum(seats_held)::int AS n FROM expired WHERE departure_id IS NOT NULL GROUP BY departure_id
    )
    UPDATE package_departures d SET seats_held = GREATEST(0, d.seats_held - totals.n)
    FROM totals WHERE d.id = totals.departure_id`);
}

async function holdSeats(db: Db, departureId: string, n: number) {
  await expireHolds(db, departureId);
  const rows = await db.update(packageDepartures)
    .set({ seatsHeld: sql`${packageDepartures.seatsHeld} + ${n}` })
    .where(and(eq(packageDepartures.id, departureId), eq(packageDepartures.status, "OPEN"),
      sql`${packageDepartures.seatsTotal} - ${packageDepartures.seatsSold} - ${packageDepartures.seatsHeld} >= ${n}`))
    .returning({ id: packageDepartures.id });
  return rows.length > 0;
}

// ── Booking creation (web, portal, partner API, admin offline) ───────────────

export interface CreateBookingInput {
  tenantId: string;
  loaded: LoadedPackage;
  quoteInput: QuoteInput;
  channel: "B2C_WEB" | "B2B_PORTAL" | "PARTNER_API" | "OFFLINE";
  contact: { name: string; email: string; phone: string };
  travellers?: PackageTraveller[];
  specialRequests?: string | null;
  agentId?: string | null; userId?: string | null;
  partnerApiKeyId?: string | null; externalReference?: string | null;
  returnUrl?: string | null; cancelUrl?: string | null;
  holdMinutes?: number;
  affiliateCode?: string | null;
  nationality?: string | null;
  marketingOptIn?: boolean;
  consent?: boolean;                       // accepted terms and privacy notice
}

export async function createPackageBooking(db: Db, input: CreateBookingInput) {
  const quote = await quoteFor(db, input.tenantId, input.loaded, input.quoteInput, { agentCommission: input.channel === "B2B_PORTAL" });
  // Affiliate codes that are unknown or switched off are ignored (never block a booking).
  let affiliateCode: string | null = null;
  const ref = (input.affiliateCode ?? "").trim().toUpperCase();
  if (/^[A-Z0-9_-]{2,40}$/.test(ref)) {
    const [aff] = await db.select({ code: packageAffiliates.code }).from(packageAffiliates)
      .where(and(eq(packageAffiliates.tenantId, input.tenantId), eq(packageAffiliates.code, ref), eq(packageAffiliates.isActive, true))).limit(1);
    affiliateCode = aff?.code ?? null;
  }
  if (input.travellers?.length) {
    const t = quote.travellerCounts;
    const count = (type: string) => input.travellers!.filter((x) => x.type === type).length;
    if (count("ADULT") !== t.adults || count("CHILD") !== t.children || count("INFANT") !== t.infants) {
      throw new PackageError("TRAVELLERS_MISMATCH", `Traveller details must list ${t.adults} adult(s), ${t.children} child(ren) and ${t.infants} infant(s)`, 400);
    }
  }
  if (quote.departureId && !(await holdSeats(db, quote.departureId, quote.paxCount))) {
    throw new PackageError("DEPARTURE_SOLD_OUT", "Those seats were just taken. Please choose another date.", 409);
  }
  const holdMinutes = input.holdMinutes ?? HOLD_MINUTES;
  try {
    const [booking] = await db.insert(packageBookings).values({
      tenantId: input.tenantId, reference: newReference(), packageId: quote.packageId, departureId: quote.departureId,
      packageTitle: quote.packageTitle, travelDate: quote.travelDate, returnDate: quote.returnDate,
      channel: input.channel, agentId: input.agentId ?? null, userId: input.userId ?? null,
      partnerApiKeyId: input.partnerApiKeyId ?? null, externalReference: input.externalReference ?? null,
      status: "HELD", paymentStatus: "UNPAID", paymentPlan: quote.paymentPlan,
      rooms: quote.rooms, paxCount: quote.paxCount, travellers: input.travellers ?? [], addons: quote.addons, priceLines: quote.lines,
      currency: quote.currency, totalAmount: quote.total.toFixed(2), depositAmount: quote.depositAmount.toFixed(2),
      agentCommission: quote.agentCommission.toFixed(2), balanceDueDate: quote.balanceDueDate,
      contactName: input.contact.name, contactEmail: input.contact.email.toLowerCase(), contactPhone: input.contact.phone,
      specialRequests: input.specialRequests ?? null,
      seatsHeld: quote.departureId ? quote.paxCount : 0,
      holdExpiresAt: new Date(Date.now() + holdMinutes * 60_000),
      returnUrl: input.returnUrl ?? null, cancelUrl: input.cancelUrl ?? null, accessToken: newAccessToken(),
      promoCode: quote.promoCode, discountAmount: quote.discountAmount.toFixed(2), hotelTier: quote.hotelTier,
      tcsAmount: quote.tcsAmount.toFixed(2), costAmount: costFor(input.loaded.pkg, quote.currency, quote.paxCount).toFixed(2),
      affiliateCode, nationality: input.nationality?.toUpperCase().slice(0, 2) ?? null,
      marketingOptIn: input.marketingOptIn ?? false, consentAt: input.consent ? new Date() : null,
    }).returning();
    return { booking, quote };
  } catch (err) {
    if (quote.departureId) {
      await db.update(packageDepartures).set({ seatsHeld: sql`GREATEST(0, ${packageDepartures.seatsHeld} - ${quote.paxCount})` }).where(eq(packageDepartures.id, quote.departureId));
    }
    throw err;
  }
}

// Amount the payer owes in total: agents pay net of their commission.
export const payableTotal = (b: Pick<PackageBookingRow, "totalAmount" | "agentCommission">) => round2(num(b.totalAmount) - num(b.agentCommission));
export const outstanding = (b: Pick<PackageBookingRow, "totalAmount" | "agentCommission" | "paidAmount">) => round2(Math.max(0, payableTotal(b) - num(b.paidAmount)));

// What the next payment should be: the deposit first (if chosen), then the balance.
export function nextPaymentDue(b: PackageBookingRow): { kind: "FULL" | "DEPOSIT" | "BALANCE"; amount: number } | null {
  const left = outstanding(b);
  if (left <= 0 || b.status === "CANCELLED" || b.status === "COMPLETED") return null;
  if (num(b.paidAmount) <= 0) {
    return b.paymentPlan === "DEPOSIT" && num(b.depositAmount) > 0 ? { kind: "DEPOSIT", amount: num(b.depositAmount) } : { kind: "FULL", amount: left };
  }
  return { kind: "BALANCE", amount: left };
}

export function bookingView(b: PackageBookingRow, opts: { includeTravellers?: boolean; includeInternal?: boolean } = {}) {
  const due = nextPaymentDue(b);
  return {
    id: b.id, reference: b.reference, externalReference: b.externalReference, packageId: b.packageId, packageTitle: b.packageTitle,
    departureId: b.departureId, travelDate: b.travelDate, returnDate: b.returnDate, channel: b.channel,
    status: b.status, paymentStatus: b.paymentStatus, paymentPlan: b.paymentPlan,
    rooms: b.rooms, paxCount: b.paxCount, addons: b.addons, priceLines: b.priceLines,
    currency: b.currency, totalAmount: num(b.totalAmount), depositAmount: num(b.depositAmount), paidAmount: num(b.paidAmount),
    agentCommission: num(b.agentCommission), payableAmount: payableTotal(b), outstandingAmount: outstanding(b),
    refundAmount: num(b.refundAmount), balanceDueDate: b.balanceDueDate, nextPayment: due,
    promoCode: b.promoCode, discountAmount: num(b.discountAmount), hotelTier: b.hotelTier, tcsAmount: num(b.tcsAmount), nationality: b.nationality,
    marketingOptIn: b.marketingOptIn,
    holdExpiresAt: b.status === "HELD" ? b.holdExpiresAt : null,
    contact: { name: b.contactName, email: b.contactEmail, phone: b.contactPhone },
    specialRequests: b.specialRequests,
    ...(opts.includeTravellers ? { travellers: b.travellers } : {}),
    ...(opts.includeInternal ? {
      internalNotes: b.internalNotes, agentId: b.agentId, userId: b.userId, partnerApiKeyId: b.partnerApiKeyId, seatsHeld: b.seatsHeld,
      costAmount: num(b.costAmount), affiliateCode: b.affiliateCode, marketingOptIn: b.marketingOptIn, consentAt: b.consentAt,
      // Margin = what Tripcod keeps before tax: selling price − tax/TCS − agent commission − supplier cost.
      margin: num(b.costAmount) > 0 ? round2(num(b.totalAmount) - num(b.tcsAmount) - priceTax(b) - num(b.agentCommission) - num(b.costAmount)) : null,
    } : {}),
    dateChangeRequest: b.dateChangeRequest ?? null,
    cancelledAt: b.cancelledAt, cancelReason: b.cancelReason, confirmedAt: b.confirmedAt, createdAt: b.createdAt, updatedAt: b.updatedAt,
  };
}

function priceTax(b: PackageBookingRow) {
  return round2((b.priceLines ?? []).filter((l) => l.kind === "TAX" && !l.label.startsWith("TCS")).reduce((s, l) => s + l.amount, 0));
}

export function customerBookingUrl(b: Pick<PackageBookingRow, "reference" | "accessToken">) {
  return `${SITE_URL}/holidays/booking/${encodeURIComponent(b.reference)}?t=${encodeURIComponent(b.accessToken)}`;
}

// ── Nomod payment link ───────────────────────────────────────────────────────

async function paymentSettings(env: Env, tenantId: string) {
  const raw = await env.TENANT_CACHE_KV.get(`admin_settings:${tenantId}:payments`).catch(() => null);
  try { return raw ? JSON.parse(raw) as Record<string, any> : null; } catch { return null; }
}

export async function createPackagePaymentLink(env: Env, db: Db, b: PackageBookingRow, opts: { successUrl?: string | null; failureUrl?: string | null } = {}) {
  const due = nextPaymentDue(b);
  if (!due) throw new PackageError("NOTHING_DUE", "Nothing is due on this booking", 409);
  if (b.status === "EXPIRED") throw new PackageError("BOOKING_EXPIRED", "The seat hold has expired. Please book again.", 410);
  if (b.status === "HELD" && b.holdExpiresAt && b.holdExpiresAt.getTime() < Date.now()) {
    throw new PackageError("BOOKING_EXPIRED", "The seat hold has expired. Please book again.", 410);
  }

  // Re-use an unpaid link for the same amount (double clicks, partner retries).
  const [pending] = await db.select().from(packagePayments)
    .where(and(eq(packagePayments.packageBookingId, b.id), eq(packagePayments.gateway, "NOMOD"), eq(packagePayments.status, "PENDING"),
      eq(packagePayments.kind, due.kind), eq(packagePayments.amount, due.amount.toFixed(2)), gte(packagePayments.createdAt, new Date(Date.now() - 20 * 60_000))))
    .orderBy(desc(packagePayments.createdAt)).limit(1);
  if (pending?.paymentUrl) return { paymentId: pending.id, paymentUrl: pending.paymentUrl, amount: due.amount, currency: b.currency, kind: due.kind };

  const settings = await paymentSettings(env, b.tenantId);
  const apiKey = settings?.nomod?.apiKey || env.NOMOD_API_KEY;
  if (!settings?.nomod?.enabled || !apiKey) throw new PackageError("PAYMENTS_UNAVAILABLE", "Online payment is not available right now. Please contact us.", 503);

  const back = customerBookingUrl(b);
  const success = opts.successUrl || b.returnUrl || `${back}&payment=success`;
  const failure = opts.failureUrl || b.cancelUrl || `${back}&payment=failed`;
  const amount = due.amount.toFixed(2);
  const label = due.kind === "DEPOSIT" ? "deposit" : due.kind === "BALANCE" ? "balance" : "payment";
  const res = await fetch("https://api.nomod.com/v1/links", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({
      currency: b.currency,
      items: [{ name: `${b.packageTitle} (${b.reference})`.slice(0, 120), amount, quantity: 1 }],
      title: `Tripcod holiday ${label}`,
      note: `Holiday ${b.reference}, travel ${b.travelDate}`,
      shipping_address_required: false, allow_tip: false,
      allow_tabby: settings.nomod.allowTabby ?? true, allow_tamara: settings.nomod.allowTamara ?? true,
      allow_service_fee: false, payment_expiry_limit: 1,
      success_url: success, failure_url: failure,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const raw = await res.text();
  let link: { id?: string; url?: string; error?: { message?: string } } = {};
  try { link = raw ? JSON.parse(raw) : {}; } catch {}
  if (!res.ok || !link.id || !link.url) {
    console.error("[packages] Nomod link failed", res.status, raw.slice(0, 300));
    throw new PackageError("PAYMENT_LINK_FAILED", "Could not start the payment. Please try again.", 502);
  }
  const [row] = await db.insert(packagePayments).values({
    packageBookingId: b.id, gateway: "NOMOD", kind: due.kind, gatewayOrderId: link.id, paymentUrl: link.url,
    amount, currency: b.currency, status: "PENDING",
  }).returning({ id: packagePayments.id });
  // Give the customer time to finish paying before the seats are released.
  if (b.status === "HELD") {
    await db.update(packageBookings).set({ holdExpiresAt: sql`GREATEST(${packageBookings.holdExpiresAt}, now() + interval '${sql.raw(String(HOLD_MINUTES))} minutes')`, updatedAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), eq(packageBookings.status, "HELD")));
  }
  return { paymentId: row.id, paymentUrl: link.url, amount: due.amount, currency: b.currency, kind: due.kind };
}

// ── Payment received (Nomod webhook, agent wallet, admin manual entry) ───────

export async function applyPackagePayment(env: Env, db: Db, paymentId: string, gatewayPaymentId?: string | null) {
  // Flip PENDING → SUCCESS once; a second webhook delivery changes nothing.
  // FAILED too: a Nomod link stays open after a declined card, so the customer
  // can retry on the same link and the later charge.completed must still count.
  const [pay] = await db.update(packagePayments)
    .set({ status: "SUCCESS", gatewayPaymentId: gatewayPaymentId ?? null, updatedAt: new Date() })
    .where(and(eq(packagePayments.id, paymentId), inArray(packagePayments.status, ["PENDING", "FAILED"])))
    .returning();
  if (!pay) return { applied: false as const };

  const [before] = await db.select().from(packageBookings).where(eq(packageBookings.id, pay.packageBookingId)).limit(1);
  if (!before) return { applied: false as const };
  const firstConfirm = before.status === "HELD" || before.status === "EXPIRED";

  const [b] = await db.update(packageBookings).set({
    paidAmount: sql`${packageBookings.paidAmount} + ${num(pay.amount)}`,
    status: sql`CASE WHEN ${packageBookings.status} IN ('HELD', 'EXPIRED') THEN 'CONFIRMED' ELSE ${packageBookings.status} END`,
    confirmedAt: sql`coalesce(${packageBookings.confirmedAt}, now())`,
    holdExpiresAt: null, updatedAt: new Date(),
  }).where(eq(packageBookings.id, before.id)).returning();

  const paymentStatus = outstanding(b) <= 0 ? "PAID" : "PARTIALLY_PAID";
  await db.update(packageBookings).set({ paymentStatus }).where(eq(packageBookings.id, b.id));
  b.paymentStatus = paymentStatus;

  if (firstConfirm && b.departureId && b.seatsHeld > 0) {
    if (before.status === "HELD") {
      await db.update(packageDepartures).set({
        seatsHeld: sql`GREATEST(0, ${packageDepartures.seatsHeld} - ${b.seatsHeld})`, seatsSold: sql`${packageDepartures.seatsSold} + ${b.seatsHeld}`,
      }).where(eq(packageDepartures.id, b.departureId));
    } else {
      // Paid after the hold lapsed: take the seats if they are still there, otherwise flag for the team.
      const got = await db.update(packageDepartures).set({ seatsSold: sql`${packageDepartures.seatsSold} + ${b.seatsHeld}` })
        .where(and(eq(packageDepartures.id, b.departureId), sql`${packageDepartures.seatsTotal} - ${packageDepartures.seatsSold} - ${packageDepartures.seatsHeld} >= ${b.seatsHeld}`))
        .returning({ id: packageDepartures.id });
      if (!got.length) {
        await db.update(packageDepartures).set({ seatsSold: sql`${packageDepartures.seatsSold} + ${b.seatsHeld}` }).where(eq(packageDepartures.id, b.departureId));
        await db.update(packageBookings).set({ internalNotes: sql`concat_ws(E'\n', ${packageBookings.internalNotes}, ${`OVERBOOKED: payment arrived after the hold expired and the departure was full (${new Date().toISOString()}).`})` })
          .where(eq(packageBookings.id, b.id));
      }
    }
  }

  if (firstConfirm && b.promoCode) {
    await db.update(packagePromoCodes).set({ usedCount: sql`${packagePromoCodes.usedCount} + 1` })
      .where(and(eq(packagePromoCodes.tenantId, b.tenantId), eq(packagePromoCodes.code, b.promoCode))).catch(() => {});
  }
  const ev = firstConfirm ? "package.booking.confirmed" : "package.payment.succeeded";
  await Promise.allSettled([
    emailPaymentReceived(env, db, b, num(pay.amount), firstConfirm),
    dispatchPartnerEvent(env, db, b, ev, { paymentId: pay.id, amount: num(pay.amount), currency: pay.currency, kind: pay.kind }),
    opsHooks.onBookingPaid(env, db, b, { firstConfirm, amount: num(pay.amount), kind: pay.kind }),
  ]);
  return { applied: true as const, booking: b };
}

// Webhook entry point: returns true when the Nomod event belonged to a package payment.
export async function handlePackageNomodEvent(env: Env, db: Db, type: string, chargeId: string | undefined, candidateIds: string[]) {
  const ids = candidateIds.filter((x) => /^[\w-]{6,100}$/.test(x)).slice(0, 100);
  if (!ids.length) return false;
  const [pay] = await db.select().from(packagePayments)
    .where(and(eq(packagePayments.gateway, "NOMOD"), inArray(packagePayments.gatewayOrderId, ids))).limit(1);
  if (!pay) return false;
  if (type === "charge.completed") {
    await applyPackagePayment(env, db, pay.id, chargeId ?? pay.gatewayOrderId);
  } else if ((type === "charge.failed" || type === "charge.cancelled") && pay.status === "PENDING") {
    await db.update(packagePayments).set({ status: "FAILED", updatedAt: new Date() }).where(eq(packagePayments.id, pay.id));
  } else if (type === "charge.refunded") {
    await db.update(packagePayments).set({ status: "REFUNDED", updatedAt: new Date() }).where(eq(packagePayments.id, pay.id));
  }
  return true;
}

// ── Cancellation ─────────────────────────────────────────────────────────────

export function refundFor(b: PackageBookingRow, policy: CancellationTier[]) {
  const paid = num(b.paidAmount);
  if (paid <= 0) return { refundPercent: 0, refundAmount: 0 };
  const days = daysUntil(b.travelDate);
  const tier = [...policy].sort((a, c) => c.daysBefore - a.daysBefore).find((t) => days >= t.daysBefore);
  const pct = tier ? Math.min(Math.max(tier.refundPercent, 0), 100) : 0;
  return { refundPercent: pct, refundAmount: round2(paid * pct / 100) };
}

export async function cancelPackageBooking(env: Env, db: Db, b: PackageBookingRow, opts: { reason: string; refundAmount?: number }) {
  if (b.status === "CANCELLED" || b.status === "EXPIRED" || b.status === "COMPLETED") {
    throw new PackageError("NOT_CANCELLABLE", `This booking is already ${b.status.toLowerCase()}`, 409);
  }
  const [pkg] = await db.select({ policy: tourPackages.cancellationPolicy }).from(tourPackages).where(eq(tourPackages.id, b.packageId)).limit(1);
  const auto = refundFor(b, pkg?.policy ?? []);
  const refundAmount = round2(Math.min(opts.refundAmount ?? auto.refundAmount, num(b.paidAmount)));

  const [row] = await db.update(packageBookings).set({
    status: "CANCELLED", cancelledAt: new Date(), cancelReason: opts.reason.slice(0, 500), refundAmount: refundAmount.toFixed(2),
    paymentStatus: refundAmount > 0 ? "REFUND_PENDING" : b.paymentStatus, holdExpiresAt: null, updatedAt: new Date(),
  }).where(and(eq(packageBookings.id, b.id), inArray(packageBookings.status, ["HELD", "CONFIRMED"]))).returning();
  if (!row) throw new PackageError("NOT_CANCELLABLE", "This booking changed meanwhile. Reload and try again.", 409);

  if (b.departureId && b.seatsHeld > 0) {
    const col = b.status === "HELD" ? packageDepartures.seatsHeld : packageDepartures.seatsSold;
    await db.update(packageDepartures).set(b.status === "HELD"
      ? { seatsHeld: sql`GREATEST(0, ${col} - ${b.seatsHeld})` }
      : { seatsSold: sql`GREATEST(0, ${col} - ${b.seatsHeld})` }).where(eq(packageDepartures.id, b.departureId));
  }
  await Promise.allSettled([
    b.status === "CONFIRMED" ? emailCancelled(env, db, row) : Promise.resolve(),
    dispatchPartnerEvent(env, db, row, "package.booking.cancelled", { refundAmount }),
    opsHooks.onBookingCancelled(env, db, row, { previousStatus: b.status }),
  ]);
  return { booking: row, refundAmount, refundPercent: auto.refundPercent };
}

// ── Emails ───────────────────────────────────────────────────────────────────

const fmt = (n: number, cur: string) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur }).format(n); } catch { return `${cur} ${n.toFixed(2)}`; } };
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

async function emailPaymentReceived(env: Env, db: Db, b: PackageBookingRow, amount: number, confirmed: boolean) {
  const left = outstanding(b);
  const rows: [string, string][] = [
    ["Booking reference", b.reference], ["Package", b.packageTitle],
    ["Travel dates", `${longDate(b.travelDate)} – ${longDate(b.returnDate)}`], ["Travellers", String(b.paxCount)],
    ["Amount received", fmt(amount, b.currency)], ["Total paid", fmt(num(b.paidAmount), b.currency)],
    ...(left > 0 ? [["Balance due", `${fmt(left, b.currency)}${b.balanceDueDate ? ` by ${longDate(b.balanceDueDate)}` : ""}`] as [string, string]] : []),
  ];
  await sendMail(env, db, b.tenantId, {
    to: b.contactEmail, category: "booking", copyOps: true, idempotencyKey: `pkg-paid:${b.id}:${num(b.paidAmount)}`,
    subject: confirmed ? `Your holiday is booked: ${b.packageTitle} (${b.reference})` : `Payment received for ${b.reference}`,
    html: emailLayout({
      title: confirmed ? "Your holiday is confirmed" : "Payment received",
      body: `<p>Hi ${escapeHtml(b.contactName)},</p><p>${confirmed ? "Thank you for booking with Tripcod. Your holiday is confirmed. Our team will send hotel vouchers and the final itinerary before you travel." : "We have received your payment. Thank you."}</p>`,
      rows, cta: { label: "View your booking", href: customerBookingUrl(b) },
    }),
  });
}

async function emailCancelled(env: Env, db: Db, b: PackageBookingRow) {
  await sendMail(env, db, b.tenantId, {
    to: b.contactEmail, category: "refund", copyOps: true, idempotencyKey: `pkg-cancel:${b.id}`,
    subject: `Holiday cancelled: ${b.reference}`,
    html: emailLayout({
      title: "Your holiday booking is cancelled",
      body: `<p>Hi ${escapeHtml(b.contactName)},</p><p>Your booking ${escapeHtml(b.reference)} for ${escapeHtml(b.packageTitle)} has been cancelled.</p>`,
      rows: [["Amount paid", fmt(num(b.paidAmount), b.currency)], ["Refund", fmt(num(b.refundAmount), b.currency)]],
      footerNote: num(b.refundAmount) > 0 ? "Refunds go back to the original payment method and usually take 5–10 working days." : undefined,
    }),
  });
}

async function emailBalanceReminder(env: Env, db: Db, b: PackageBookingRow) {
  const left = outstanding(b);
  await sendMail(env, db, b.tenantId, {
    to: b.contactEmail, category: "booking", idempotencyKey: `pkg-balance:${b.id}:${todayIso()}`,
    subject: `Balance due for your holiday ${b.reference}`,
    html: emailLayout({
      title: "Your holiday balance is due",
      body: `<p>Hi ${escapeHtml(b.contactName)},</p><p>The balance for ${escapeHtml(b.packageTitle)} is due${b.balanceDueDate ? ` by <strong>${longDate(b.balanceDueDate)}</strong>` : ""}. Please pay it to keep your booking.</p>`,
      rows: [["Booking reference", b.reference], ["Travel date", longDate(b.travelDate)], ["Balance", fmt(left, b.currency)]],
      cta: { label: "Pay balance", href: customerBookingUrl(b) },
    }),
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
}

// ── Partner webhooks ─────────────────────────────────────────────────────────

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(sig), (x) => x.toString(16).padStart(2, "0")).join("");
}

// Signed like the flight partner webhooks: X-Tripcod-Signature = sha256=HMAC(timestamp + "." + body).
export async function dispatchPartnerEvent(env: Env, db: Db, b: PackageBookingRow, type: string, extra: Record<string, unknown> = {}) {
  if (b.channel !== "PARTNER_API") return;
  const configs = await db.select().from(webhookConfigs)
    .where(and(eq(webhookConfigs.tenantId, b.tenantId), eq(webhookConfigs.isActive, true)));
  const targets = configs.filter((c) => c.secret && (c.events.includes("*") || c.events.includes(type) || c.events.includes("package.*")));
  if (!targets.length) return;
  const payload = JSON.stringify({
    eventId: crypto.randomUUID(), type, createdAt: new Date().toISOString(),
    data: { booking: bookingView(b), ...extra },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  await Promise.allSettled(targets.map(async (t) => {
    let url: URL; try { url = new URL(t.url); } catch { return; }
    if (url.protocol !== "https:") return;
    const signature = await hmacHex(t.secret!, `${timestamp}.${payload}`);
    const res = await fetch(url.toString(), {
      method: "POST", body: payload, signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/json", "x-tripcod-timestamp": timestamp, "x-tripcod-signature": `sha256=${signature}`, "x-tripcod-event": type },
    });
    if (!res.ok) console.warn(`[packages] webhook ${type} → ${t.name}: HTTP ${res.status}`);
  }));
}

// ── Cron sweep: release lapsed holds, balance reminders, finish past trips ───

export async function sweepPackages(env: Env, db: Db) {
  await expireHolds(db);
  const soon = addDays(todayIso(), 7);
  const due = await db.select().from(packageBookings).where(and(
    eq(packageBookings.status, "CONFIRMED"), eq(packageBookings.paymentStatus, "PARTIALLY_PAID"),
    lte(packageBookings.balanceDueDate, soon),
    sql`(${packageBookings.lastReminderAt} IS NULL OR ${packageBookings.lastReminderAt} < now() - interval '3 days')`,
  )).limit(200);
  let reminded = 0;
  for (const b of due) {
    await emailBalanceReminder(env, db, b).catch((e) => console.error("[packages] reminder", b.reference, e));
    await db.update(packageBookings).set({ lastReminderAt: new Date() }).where(eq(packageBookings.id, b.id));
    reminded += 1;
  }
  const done = await db.update(packageBookings).set({ status: "COMPLETED", updatedAt: new Date() })
    .where(and(eq(packageBookings.status, "CONFIRMED"), eq(packageBookings.paymentStatus, "PAID"), sql`${packageBookings.returnDate} < current_date`))
    .returning({ id: packageBookings.id });
  const extras = await opsHooks.sweep(env, db).catch((e) => { console.error("[packages] ops sweep", e); return null; });
  const ai = await aiHooks.sweep(env, db).catch((e) => { console.error("[packages] ai sweep", e); return null; });
  return { reminded, completed: done.length, extras, ai };
}
