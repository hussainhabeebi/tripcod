// Admin → Packages. Catalogue editing, departures and seat inventory, media,
// bookings (incl. offline bookings, manual payments, cancellations/refunds),
// enquiries, reviews and reports.
//
// Mounted at /api/admin/packages, /api/admin/package-bookings,
// /api/admin/package-enquiries, /api/admin/package-reviews, /api/admin/package-reports.

import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import {
  tourPackages, packageItineraryDays, packageDepartures, packagePrices, packageAddons,
  packageBookings, packagePayments, packageEnquiries, packageReviews, users,
} from "@tripcod/db/schema";
import type { Env, Variables } from "../../types.js";
import { audit } from "../../lib/agent-program.js";
import {
  PackageError, applyPackagePayment, bookingView, quoteFor, cancelPackageBooking, createPackageBooking, createPackagePaymentLink,
  customerBookingUrl, expireHolds, fromPrice, loadPackage, nextPaymentDue, refundFor, round2, seatsLeft, slugify, addDays, CURRENCIES,
} from "../../lib/packages.js";
import { background, contactSchema, packageErrorResponse, quoteSchema, travellerSchema } from "../packages.js";
import { aiHooks } from "../../lib/package-ai-hooks.js";
import { checkBookingNomodPayments, sweepPackageNomodPayments } from "../../lib/package-nomod.js";
import { adminPackageActions, approvePackageDateChange, changePackageDate, declinePackageDateChange, deletePackageBooking } from "../../lib/package-changes.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const ip = (c: Ctx) => c.req.header("cf-connecting-ip") ?? null;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const strList = z.array(z.string().trim().min(1).max(500)).max(60);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ── Catalogue ────────────────────────────────────────────────────────────────

export const packagesAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const translationSchema = z.object({
  title: z.string().max(200).optional(), subtitle: z.string().max(300).optional(), overview: z.string().max(10000).optional(),
  highlights: strList.optional(), inclusions: strList.optional(), exclusions: strList.optional(),
});

const packageSchema = z.object({
  title: z.string().trim().min(3).max(200),
  slug: z.string().trim().max(90).optional(),
  type: z.enum(["FIXED_DEPARTURE", "FLEXIBLE", "CUSTOM_QUOTE"]),
  category: z.string().trim().min(2).max(40).transform((s) => s.toUpperCase().replace(/\s+/g, "_")),
  subtitle: z.string().max(300).nullable().optional(),
  destinations: strList.default([]),
  countryCodes: z.array(z.string().length(2).transform((s) => s.toUpperCase())).max(20).default([]),
  departureCity: z.string().max(80).nullable().optional(),
  nights: z.number().int().min(0).max(60),
  days: z.number().int().min(1).max(61),
  overview: z.string().max(10000).nullable().optional(),
  highlights: strList.default([]), inclusions: strList.default([]), exclusions: strList.default([]),
  terms: z.string().max(20000).nullable().optional(),
  cancellationPolicy: z.array(z.object({ daysBefore: z.number().int().min(0).max(365), refundPercent: z.number().min(0).max(100) })).max(10).default([]),
  heroImage: z.string().url().max(500).nullable().optional(),
  gallery: z.array(z.string().url().max(500)).max(30).default([]),
  mapPoints: z.array(z.object({ name: z.string().max(80), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })).max(30).default([]),
  baseCurrency: z.enum(CURRENCIES).default("INR"),
  taxPercent: z.number().min(0).max(50).default(0),
  allowDeposit: z.boolean().default(false),
  depositType: z.enum(["PERCENT", "FIXED"]).default("PERCENT"),
  depositValue: z.number().min(0).max(10_000_000).default(0),
  balanceDueDays: z.number().int().min(0).max(180).default(30),
  minAdvanceDays: z.number().int().min(0).max(180).default(3),
  minPax: z.number().int().min(1).max(100).default(1),
  maxPax: z.number().int().min(1).max(200).default(20),
  agentCommissionPercent: z.number().min(0).max(50).default(0),
  b2cVisible: z.boolean().default(true), b2bVisible: z.boolean().default(true), apiVisible: z.boolean().default(true),
  featured: z.boolean().default(false), sortOrder: z.number().int().min(-1000).max(1000).default(0),
  seoTitle: z.string().max(120).nullable().optional(), seoDescription: z.string().max(320).nullable().optional(),
  translations: z.record(z.enum(["ar", "ml", "hi", "ru", "fr"]), translationSchema).default({}),
  pricingRules: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("EARLY_BIRD"), minDaysBefore: z.number().int().min(1).max(730), percent: z.number().min(-90).max(0) }),
    z.object({ type: z.literal("LAST_MINUTE"), maxDaysBefore: z.number().int().min(0).max(120), percent: z.number().min(-90).max(200) }),
    z.object({ type: z.literal("LOW_SEATS"), maxSeatsLeft: z.number().int().min(1).max(500), percent: z.number().min(-90).max(200) }),
    z.object({ type: z.literal("GROUP"), minPax: z.number().int().min(2).max(200), percent: z.number().min(-90).max(0) }),
  ])).max(12).default([]),
  hotelTiers: z.array(z.object({
    code: z.string().trim().regex(/^[A-Z0-9_]{2,20}$/, "Use capital letters, digits or _ for the code"), name: z.string().trim().min(2).max(60),
    description: z.string().max(300).optional(), supplements: z.record(z.enum(CURRENCIES), z.number().min(0).max(10_000_000)).default({}),
  })).max(6).default([]),
  costs: z.record(z.enum(CURRENCIES), z.object({ perPerson: z.number().min(0).max(100_000_000).optional(), perBooking: z.number().min(0).max(100_000_000).optional() })).default({}),
  taxMode: z.enum(["NONE", "GST_INDIA", "VAT_UAE"]).default("NONE"),
  tcsApplicable: z.boolean().default(false),
  tcsPercent: z.number().min(0).max(30).default(5),
  visaRules: z.array(z.object({
    nationalities: z.array(z.string().length(2).transform((x) => x.toUpperCase())).min(1).max(250),
    requirement: z.enum(["VISA_FREE", "VISA_ON_ARRIVAL", "E_VISA", "VISA_REQUIRED"]), note: z.string().max(500).optional(), includedInPackage: z.boolean().optional(),
  })).max(30).default([]),
  visaDefaultNote: z.string().max(500).nullable().optional(),
  minGroupSize: z.number().int().min(0).max(500).default(0),
  alertDaysBefore: z.number().int().min(1).max(180).default(21),
}).refine((p) => p.maxPax >= p.minPax, { message: "Maximum travellers must be at least the minimum", path: ["maxPax"] })
  .refine((p) => p.depositType !== "PERCENT" || p.depositValue <= 100, { message: "Deposit percent must be 100 or less", path: ["depositValue"] });

type PackageInput = z.infer<typeof packageSchema>;
function toRow(p: PackageInput) {
  const { slug: _s, taxPercent, depositValue, agentCommissionPercent, tcsPercent, ...rest } = p;
  return { ...rest, taxPercent: taxPercent.toFixed(2), depositValue: depositValue.toFixed(2), agentCommissionPercent: agentCommissionPercent.toFixed(2), tcsPercent: tcsPercent.toFixed(2) };
}

async function uniqueSlug(c: Ctx, base: string, exceptId?: string) {
  // These words are API paths next to /:slug, so a package may not use them.
  const reserved = ["bookings", "enquiries", "media", "new", "ai", "ops"];
  const root = reserved.includes(slugify(base)) ? `${slugify(base)}-package` : slugify(base);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await c.get("db").select({ id: tourPackages.id }).from(tourPackages)
      .where(and(eq(tourPackages.tenantId, c.get("tenantId")), eq(tourPackages.slug, candidate))).limit(1);
    if (!hit || hit.id === exceptId) return candidate;
  }
  return `${root}-${crypto.randomUUID().slice(0, 6)}`;
}

async function ownPackage(c: Ctx, id: string) {
  const [p] = await c.get("db").select().from(tourPackages).where(and(eq(tourPackages.id, id), eq(tourPackages.tenantId, c.get("tenantId")))).limit(1);
  if (!p) throw new PackageError("PACKAGE_NOT_FOUND", "Package not found", 404);
  return p;
}

async function refreshFromPrice(c: Ctx, packageId: string) {
  const [p] = await c.get("db").select({ baseCurrency: tourPackages.baseCurrency }).from(tourPackages).where(eq(tourPackages.id, packageId)).limit(1);
  const prices = await c.get("db").select().from(packagePrices).where(eq(packagePrices.packageId, packageId));
  const from = p ? fromPrice(prices, p.baseCurrency) : null;
  await c.get("db").update(tourPackages).set({ fromPrice: from == null ? null : from.toFixed(2), updatedAt: new Date() }).where(eq(tourPackages.id, packageId));
}

packagesAdminRoutes.get("/", async (c) => {
  const db = c.get("db");
  const status = c.req.query("status");
  const q = c.req.query("q")?.trim();
  const conds = [eq(tourPackages.tenantId, c.get("tenantId"))];
  if (status && ["DRAFT", "PUBLISHED", "ARCHIVED"].includes(status)) conds.push(eq(tourPackages.status, status as "DRAFT"));
  if (q) conds.push(or(ilike(tourPackages.title, `%${q}%`), sql`${tourPackages.destinations}::text ILIKE ${`%${q}%`}`)!);
  const rows = await db.select().from(tourPackages).where(and(...conds)).orderBy(asc(tourPackages.sortOrder), desc(tourPackages.updatedAt)).limit(500);
  const ids = rows.map((r) => r.id);
  const [deps, sales] = ids.length ? await Promise.all([
    db.select({ id: packageDepartures.packageId, upcoming: sql<number>`count(*) FILTER (WHERE ${packageDepartures.startDate} >= current_date)::int`,
      seatsTotal: sql<number>`coalesce(sum(${packageDepartures.seatsTotal}) FILTER (WHERE ${packageDepartures.startDate} >= current_date), 0)::int`,
      seatsSold: sql<number>`coalesce(sum(${packageDepartures.seatsSold}) FILTER (WHERE ${packageDepartures.startDate} >= current_date), 0)::int` })
      .from(packageDepartures).where(inArray(packageDepartures.packageId, ids)).groupBy(packageDepartures.packageId),
    db.select({ id: packageBookings.packageId, bookings: sql<number>`count(*)::int`, currency: packageBookings.currency, revenue: sql<number>`coalesce(sum(${packageBookings.paidAmount}), 0)::float` })
      .from(packageBookings).where(and(inArray(packageBookings.packageId, ids), inArray(packageBookings.status, ["CONFIRMED", "COMPLETED"])))
      .groupBy(packageBookings.packageId, packageBookings.currency),
  ]) : [[], []];
  const depBy = new Map(deps.map((d) => [d.id, d]));
  return c.json({
    packages: rows.map((p) => ({
      id: p.id, slug: p.slug, title: p.title, status: p.status, type: p.type, category: p.category, destinations: p.destinations,
      nights: p.nights, days: p.days, heroImage: p.heroImage, featured: p.featured, fromPrice: p.fromPrice == null ? null : num(p.fromPrice),
      baseCurrency: p.baseCurrency, b2cVisible: p.b2cVisible, b2bVisible: p.b2bVisible, apiVisible: p.apiVisible, viewCount: p.viewCount,
      updatedAt: p.updatedAt, departures: depBy.get(p.id) ?? { upcoming: 0, seatsTotal: 0, seatsSold: 0 },
      sales: sales.filter((s) => s.id === p.id).map((s) => ({ currency: s.currency, bookings: s.bookings, revenue: round2(s.revenue) })),
    })),
  });
});

packagesAdminRoutes.post("/", zValidator("json", packageSchema), async (c) => {
  const body = c.req.valid("json");
  const slug = await uniqueSlug(c, body.slug || body.title);
  const [row] = await c.get("db").insert(tourPackages).values({
    ...toRow(body), slug, tenantId: c.get("tenantId"), status: "DRAFT", createdById: c.get("userId") ?? null,
  }).returning();
  background(c, aiHooks.onPackageSaved(c.env, c.get("db"), row.id));
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_CREATED", entity: "TourPackage", entityId: row.id, after: { title: row.title }, ip: ip(c) });
  return c.json({ package: row }, 201);
});

packagesAdminRoutes.post("/media", async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  const packageId = String(form?.get("packageId") ?? "new").replace(/[^\w-]/g, "").slice(0, 64) || "new";
  if (!(file instanceof File) || !["image/jpeg", "image/png", "image/webp", "image/avif"].includes(file.type)) return c.json({ error: "Upload a JPG, PNG, WEBP or AVIF image" }, 400);
  if (file.size > 5 * 1024 * 1024) return c.json({ error: "Images must be under 5 MB" }, 413);
  const ext = file.type.split("/")[1].replace("jpeg", "jpg");
  const key = `packages/${c.get("tenantId")}/${packageId}/${crypto.randomUUID()}.${ext}`;
  await c.env.PUBLIC_ASSETS_R2.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  return c.json({ url: `${new URL(c.req.url).origin}/api/packages/media/${key}`, key }, 201);
});

packagesAdminRoutes.get("/:id", async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    await expireHolds(c.get("db"));
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), p.id, "ADMIN");
    const reviews = await c.get("db").select().from(packageReviews).where(eq(packageReviews.packageId, p.id)).orderBy(desc(packageReviews.createdAt)).limit(100);
    return c.json({
      package: loaded.pkg, itinerary: loaded.days, prices: loaded.prices, addons: loaded.addons, reviews,
      departures: loaded.departures.map((d) => ({ ...d, seatsLeft: seatsLeft(d) })),
    });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.put("/:id", zValidator("json", packageSchema), async (c) => {
  try {
    const before = await ownPackage(c, c.req.param("id"));
    const body = c.req.valid("json");
    const slug = body.slug && slugify(body.slug) !== before.slug ? await uniqueSlug(c, body.slug, before.id) : before.slug;
    const [row] = await c.get("db").update(tourPackages).set({ ...toRow(body), slug, updatedAt: new Date() }).where(eq(tourPackages.id, before.id)).returning();
    await refreshFromPrice(c, before.id);
    background(c, aiHooks.onPackageSaved(c.env, c.get("db"), before.id));
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_UPDATED", entity: "TourPackage", entityId: row.id, before: { title: before.title, slug: before.slug }, after: { title: row.title, slug: row.slug }, ip: ip(c) });
    return c.json({ package: row });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.post("/:id/status", zValidator("json", z.object({ status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]) })), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const { status } = c.req.valid("json");
    if (status === "PUBLISHED") {
      const problems: string[] = [];
      const [prices, deps, days] = await Promise.all([
        c.get("db").select({ id: packagePrices.id }).from(packagePrices).where(eq(packagePrices.packageId, p.id)),
        c.get("db").select({ id: packageDepartures.id }).from(packageDepartures).where(and(eq(packageDepartures.packageId, p.id), sql`${packageDepartures.startDate} >= current_date`, eq(packageDepartures.status, "OPEN"))),
        c.get("db").select({ id: packageItineraryDays.id }).from(packageItineraryDays).where(eq(packageItineraryDays.packageId, p.id)),
      ]);
      if (!p.heroImage) problems.push("Add a cover image");
      if (!days.length) problems.push("Add at least one itinerary day");
      if (p.type !== "CUSTOM_QUOTE" && !prices.length) problems.push("Add prices");
      if (p.type === "FIXED_DEPARTURE" && !deps.length) problems.push("Add an upcoming open departure");
      if (problems.length) return c.json({ error: `Cannot publish yet: ${problems.join("; ")}`, problems }, 422);
    }
    const [row] = await c.get("db").update(tourPackages).set({ status, updatedAt: new Date(), ...(status === "PUBLISHED" && !p.publishedAt ? { publishedAt: new Date() } : {}) })
      .where(eq(tourPackages.id, p.id)).returning();
    background(c, aiHooks.onPackageSaved(c.env, c.get("db"), p.id));
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: `PACKAGE_${status}`, entity: "TourPackage", entityId: p.id, before: { status: p.status }, after: { status }, ip: ip(c) });
    return c.json({ package: row });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.post("/:id/duplicate", async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const db = c.get("db");
    const { id: _id, slug: _slug, createdAt: _c, updatedAt: _u, publishedAt: _p, viewCount: _v, ...copy } = p;
    const [row] = await db.insert(tourPackages).values({ ...copy, title: `${p.title} (copy)`, slug: await uniqueSlug(c, `${p.slug}-copy`), status: "DRAFT", featured: false, createdById: c.get("userId") ?? null }).returning();
    const [days, prices, addons] = await Promise.all([
      db.select().from(packageItineraryDays).where(eq(packageItineraryDays.packageId, p.id)),
      db.select().from(packagePrices).where(eq(packagePrices.packageId, p.id)),
      db.select().from(packageAddons).where(eq(packageAddons.packageId, p.id)),
    ]);
    if (days.length) await db.insert(packageItineraryDays).values(days.map(({ id: _i, ...d }) => ({ ...d, packageId: row.id })));
    if (prices.length) await db.insert(packagePrices).values(prices.map(({ id: _i, ...d }) => ({ ...d, packageId: row.id })));
    if (addons.length) await db.insert(packageAddons).values(addons.map(({ id: _i, ...d }) => ({ ...d, packageId: row.id })));
    return c.json({ package: row }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.delete("/:id", async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const [{ n }] = await c.get("db").select({ n: sql<number>`count(*)::int` }).from(packageBookings).where(eq(packageBookings.packageId, p.id));
    if (n > 0) {
      await c.get("db").update(tourPackages).set({ status: "ARCHIVED", updatedAt: new Date() }).where(eq(tourPackages.id, p.id));
      return c.json({ ok: true, archived: true, message: "This package has bookings, so it was archived instead of deleted." });
    }
    await c.get("db").delete(tourPackages).where(eq(tourPackages.id, p.id));
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_DELETED", entity: "TourPackage", entityId: p.id, before: { title: p.title }, ip: ip(c) });
    return c.json({ ok: true, deleted: true });
  } catch (err) { return packageErrorResponse(c, err); }
});

// Itinerary: the whole list is saved at once (keeps drag-to-reorder simple).
packagesAdminRoutes.put("/:id/itinerary", zValidator("json", z.object({
  days: z.array(z.object({
    title: z.string().trim().min(1).max(200), description: z.string().max(5000).nullable().optional(),
    meals: z.array(z.enum(["B", "L", "D"])).max(3).default([]), hotelName: z.string().max(200).nullable().optional(),
    hotelStars: z.number().int().min(1).max(7).nullable().optional(), activities: strList.default([]), image: z.string().url().max(500).nullable().optional(),
  })).max(60),
})), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const { days } = c.req.valid("json");
    await c.get("db").delete(packageItineraryDays).where(eq(packageItineraryDays.packageId, p.id));
    if (days.length) await c.get("db").insert(packageItineraryDays).values(days.map((d, i) => ({ ...d, dayNumber: i + 1, packageId: p.id })));
    await c.get("db").update(tourPackages).set({ updatedAt: new Date() }).where(eq(tourPackages.id, p.id));
    background(c, aiHooks.onPackageSaved(c.env, c.get("db"), p.id));
    return c.json({ ok: true, count: days.length });
  } catch (err) { return packageErrorResponse(c, err); }
});

const money = z.number().min(0).max(100_000_000);
packagesAdminRoutes.put("/:id/prices", zValidator("json", z.object({
  prices: z.array(z.object({
    currency: z.enum(CURRENCIES), roomType: z.enum(["SINGLE", "TWIN", "TRIPLE"]),
    adultPrice: money.refine((n) => n > 0, "Adult price must be above 0"), childWithBedPrice: money.default(0), childNoBedPrice: money.default(0), infantPrice: money.default(0),
  })).max(9),
})), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const { prices } = c.req.valid("json");
    const keys = new Set(prices.map((x) => `${x.currency}:${x.roomType}`));
    if (keys.size !== prices.length) return c.json({ error: "Each currency and room type can appear only once" }, 400);
    await c.get("db").delete(packagePrices).where(eq(packagePrices.packageId, p.id));
    if (prices.length) {
      await c.get("db").insert(packagePrices).values(prices.map((x) => ({
        packageId: p.id, currency: x.currency, roomType: x.roomType, adultPrice: x.adultPrice.toFixed(2),
        childWithBedPrice: x.childWithBedPrice.toFixed(2), childNoBedPrice: x.childNoBedPrice.toFixed(2), infantPrice: x.infantPrice.toFixed(2),
      })));
    }
    await refreshFromPrice(c, p.id);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_PRICES_UPDATED", entity: "TourPackage", entityId: p.id, after: prices, ip: ip(c) });
    return c.json({ ok: true });
  } catch (err) { return packageErrorResponse(c, err); }
});

// Add-ons are upserted by id so add-ons already referenced by bookings keep their id.
packagesAdminRoutes.put("/:id/addons", zValidator("json", z.object({
  addons: z.array(z.object({
    id: z.string().max(64).optional(), name: z.string().trim().min(1).max(120), description: z.string().max(1000).nullable().optional(),
    pricing: z.enum(["PER_PERSON", "PER_BOOKING"]), prices: z.record(z.enum(CURRENCIES), money).default({}), isActive: z.boolean().default(true),
  })).max(30),
})), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const db = c.get("db");
    const { addons } = c.req.valid("json");
    const existing = await db.select({ id: packageAddons.id }).from(packageAddons).where(eq(packageAddons.packageId, p.id));
    const keep = new Set(addons.map((a) => a.id).filter(Boolean));
    const drop = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
    if (drop.length) await db.delete(packageAddons).where(inArray(packageAddons.id, drop));
    for (const [i, a] of addons.entries()) {
      const values = { name: a.name, description: a.description ?? null, pricing: a.pricing, prices: a.prices, isActive: a.isActive, sortOrder: i };
      if (a.id && existing.some((e) => e.id === a.id)) await db.update(packageAddons).set(values).where(eq(packageAddons.id, a.id));
      else await db.insert(packageAddons).values({ ...values, packageId: p.id });
    }
    return c.json({ ok: true });
  } catch (err) { return packageErrorResponse(c, err); }
});

// Departures: one date, a list of dates, or a repeating pattern (e.g. every Friday Jan–Mar).
packagesAdminRoutes.post("/:id/departures", zValidator("json", z.object({
  dates: z.array(dateStr).max(200).optional(),
  pattern: z.object({ from: dateStr, to: dateStr, weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7) }).optional(),
  seatsTotal: z.number().int().min(1).max(1000),
  priceAdjustmentPercent: z.number().min(-90).max(500).default(0),
  note: z.string().max(300).optional(),
}).refine((v) => v.dates?.length || v.pattern, { message: "Give dates or a pattern" })), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const body = c.req.valid("json");
    const set = new Set(body.dates ?? []);
    if (body.pattern) {
      let d = body.pattern.from;
      for (let i = 0; i < 400 && d <= body.pattern.to; i++, d = addDays(d, 1)) {
        if (body.pattern.weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) set.add(d);
      }
    }
    const today = new Date().toISOString().slice(0, 10);
    const dates = [...set].filter((d) => d >= today).sort().slice(0, 200);
    if (!dates.length) return c.json({ error: "No future dates to add" }, 400);
    const span = Math.max(p.days - 1, p.nights);
    const rows = await c.get("db").insert(packageDepartures).values(dates.map((d) => ({
      packageId: p.id, startDate: d, endDate: addDays(d, span), seatsTotal: body.seatsTotal,
      priceAdjustmentPercent: body.priceAdjustmentPercent.toFixed(2), note: body.note ?? null,
    }))).onConflictDoNothing().returning({ id: packageDepartures.id });
    return c.json({ ok: true, added: rows.length, skipped: dates.length - rows.length }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.patch("/:id/departures/:depId", zValidator("json", z.object({
  seatsTotal: z.number().int().min(0).max(1000).optional(), status: z.enum(["OPEN", "CLOSED", "CANCELLED"]).optional(),
  priceAdjustmentPercent: z.number().min(-90).max(500).optional(), note: z.string().max(300).nullable().optional(),
})), async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const body = c.req.valid("json");
    const [dep] = await c.get("db").select().from(packageDepartures).where(and(eq(packageDepartures.id, c.req.param("depId")), eq(packageDepartures.packageId, p.id))).limit(1);
    if (!dep) return c.json({ error: "Departure not found" }, 404);
    if (body.seatsTotal !== undefined && body.seatsTotal < dep.seatsSold + dep.seatsHeld) {
      return c.json({ error: `${dep.seatsSold + dep.seatsHeld} seats are already sold or held` }, 409);
    }
    const [row] = await c.get("db").update(packageDepartures).set({
      ...(body.seatsTotal !== undefined ? { seatsTotal: body.seatsTotal } : {}),
      ...(body.status ? { status: body.status } : {}),
      ...(body.priceAdjustmentPercent !== undefined ? { priceAdjustmentPercent: body.priceAdjustmentPercent.toFixed(2) } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
    }).where(eq(packageDepartures.id, dep.id)).returning();
    return c.json({ departure: { ...row, seatsLeft: seatsLeft(row) } });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagesAdminRoutes.delete("/:id/departures/:depId", async (c) => {
  try {
    const p = await ownPackage(c, c.req.param("id"));
    const [{ n }] = await c.get("db").select({ n: sql<number>`count(*)::int` }).from(packageBookings).where(eq(packageBookings.departureId, c.req.param("depId")));
    if (n > 0) return c.json({ error: "This departure has bookings. Close or cancel it instead." }, 409);
    await c.get("db").delete(packageDepartures).where(and(eq(packageDepartures.id, c.req.param("depId")), eq(packageDepartures.packageId, p.id)));
    return c.json({ ok: true });
  } catch (err) { return packageErrorResponse(c, err); }
});

// ── Bookings ─────────────────────────────────────────────────────────────────

export const packageBookingsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

async function ownBooking(c: Ctx, id: string) {
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")), or(eq(packageBookings.id, id), eq(packageBookings.reference, id.toUpperCase())),
  )).limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

packageBookingsAdminRoutes.get("/", async (c) => {
  await expireHolds(c.get("db"));
  const q = c.req.query();
  const conds = [eq(packageBookings.tenantId, c.get("tenantId"))];
  if (q.status) conds.push(eq(packageBookings.status, q.status as "HELD"));
  if (q.paymentStatus) conds.push(eq(packageBookings.paymentStatus, q.paymentStatus as "PAID"));
  if (q.channel) conds.push(eq(packageBookings.channel, q.channel as "B2C_WEB"));
  if (q.packageId) conds.push(eq(packageBookings.packageId, q.packageId));
  if (q.departureId) conds.push(eq(packageBookings.departureId, q.departureId));
  if (q.from) conds.push(gte(packageBookings.travelDate, q.from));
  if (q.to) conds.push(lte(packageBookings.travelDate, q.to));
  if (q.request === "DATE_CHANGE") conds.push(sql`${packageBookings.dateChangeRequest} IS NOT NULL`);
  if (q.q) {
    const like = `%${q.q.trim()}%`;
    conds.push(or(ilike(packageBookings.reference, like), ilike(packageBookings.contactName, like), ilike(packageBookings.contactEmail, like),
      ilike(packageBookings.contactPhone, like), ilike(packageBookings.packageTitle, like), ilike(packageBookings.externalReference, like))!);
  }
  const rows = await c.get("db").select().from(packageBookings).where(and(...conds)).orderBy(desc(packageBookings.createdAt)).limit(Math.min(Number(q.limit) || 200, 500));
  return c.json({ bookings: rows.map((b) => bookingView(b, { includeInternal: true })) });
});

// Exact price for the offline booking form (same rules as the website).
packageBookingsAdminRoutes.post("/quote", zValidator("json", quoteSchema.extend({ packageId: z.string(), currency: z.enum(CURRENCIES) })), async (c) => {
  try {
    const body = c.req.valid("json");
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), body.packageId, "ADMIN");
    return c.json(await quoteFor(c.get("db"), c.get("tenantId"), loaded, body));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/offline", zValidator("json", quoteSchema.extend({
  packageId: z.string(), currency: z.enum(CURRENCIES),
  contact: contactSchema, travellers: z.array(travellerSchema).max(40).optional(), specialRequests: z.string().max(1000).optional(),
  internalNotes: z.string().max(2000).optional(),
  payment: z.object({ amount: z.number().min(0), note: z.string().max(300).optional() }).optional(),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    const db = c.get("db");
    const loaded = await loadPackage(db, c.get("tenantId"), body.packageId, "ADMIN");
    const { booking } = await createPackageBooking(db, {
      tenantId: c.get("tenantId"), loaded, channel: "OFFLINE", quoteInput: body, contact: body.contact,
      travellers: body.travellers, specialRequests: body.specialRequests, userId: null, holdMinutes: 60 * 24,
    });
    if (body.internalNotes) await db.update(packageBookings).set({ internalNotes: body.internalNotes }).where(eq(packageBookings.id, booking.id));
    let final = booking;
    if (body.payment && body.payment.amount > 0) {
      const [pay] = await db.insert(packagePayments).values({
        packageBookingId: booking.id, gateway: "MANUAL", kind: nextPaymentDue(booking)?.kind ?? "FULL", amount: body.payment.amount.toFixed(2), currency: booking.currency,
        status: "PENDING", note: body.payment.note ?? "Recorded with offline booking", performedById: c.get("userId") ?? null,
      }).returning({ id: packagePayments.id });
      const r = await applyPackagePayment(c.env, db, pay.id, null);
      if (r.applied) final = r.booking;
    }
    await audit(db, { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_OFFLINE", entity: "PackageBooking", entityId: booking.id, after: { reference: booking.reference }, ip: ip(c) });
    return c.json({ booking: bookingView(final, { includeTravellers: true, includeInternal: true }), bookingUrl: customerBookingUrl(final) }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

// Ask Nomod about every unpaid package payment link from the last 3 days.
packageBookingsAdminRoutes.post("/check-payments", async (c) => {
  const r = await sweepPackageNomodPayments(c.env, c.get("db"), 72);
  return c.json(r);
});

// Ask Nomod about this booking's unpaid links now.
packageBookingsAdminRoutes.post("/:id/check-payment", async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const results = await checkBookingNomodPayments(c.env, c.get("db"), b, { force: true });
    return c.json({ results });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.get("/:id", async (c) => {
  try {
    let b = await ownBooking(c, c.req.param("id"));
    if (b.status === "HELD" || b.status === "EXPIRED" || b.paymentStatus === "PARTIALLY_PAID") {
      const r = await checkBookingNomodPayments(c.env, c.get("db"), b).catch(() => []);
      if (r.some((x) => x.outcome === "PAID")) b = await ownBooking(c, b.id);
    }
    const db = c.get("db");
    const [payments, [pkg]] = await Promise.all([
      db.select().from(packagePayments).where(eq(packagePayments.packageBookingId, b.id)).orderBy(desc(packagePayments.createdAt)),
      db.select({ slug: tourPackages.slug, title: tourPackages.title, policy: tourPackages.cancellationPolicy }).from(tourPackages).where(eq(tourPackages.id, b.packageId)).limit(1),
    ]);
    // Future open departures of the package, for moving a fixed-departure booking.
    const departures = b.departureId ? await db.select({
      id: packageDepartures.id, startDate: packageDepartures.startDate, endDate: packageDepartures.endDate,
      seatsLeft: sql<number>`(${packageDepartures.seatsTotal} - ${packageDepartures.seatsSold} - ${packageDepartures.seatsHeld})::int`,
    }).from(packageDepartures).where(and(eq(packageDepartures.packageId, b.packageId), eq(packageDepartures.status, "OPEN"), sql`${packageDepartures.startDate} > current_date`))
      .orderBy(asc(packageDepartures.startDate)).limit(100) : [];
    return c.json({
      booking: bookingView(b, { includeTravellers: true, includeInternal: true }),
      payments, package: pkg ?? null, bookingUrl: customerBookingUrl(b),
      suggestedRefund: refundFor(b, pkg?.policy ?? []),
      actions: adminPackageActions(b), departures,
    });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.patch("/:id", zValidator("json", z.object({
  contact: contactSchema.optional(), travellers: z.array(travellerSchema).max(40).optional(),
  specialRequests: z.string().max(1000).nullable().optional(), internalNotes: z.string().max(5000).nullable().optional(),
  balanceDueDate: dateStr.nullable().optional(),
})), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const body = c.req.valid("json");
    const [row] = await c.get("db").update(packageBookings).set({
      ...(body.contact ? { contactName: body.contact.name, contactEmail: body.contact.email.toLowerCase(), contactPhone: body.contact.phone } : {}),
      ...(body.travellers ? { travellers: body.travellers } : {}),
      ...(body.specialRequests !== undefined ? { specialRequests: body.specialRequests } : {}),
      ...(body.internalNotes !== undefined ? { internalNotes: body.internalNotes } : {}),
      ...(body.balanceDueDate !== undefined ? { balanceDueDate: body.balanceDueDate } : {}),
      updatedAt: new Date(),
    }).where(eq(packageBookings.id, b.id)).returning();
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_UPDATED", entity: "PackageBooking", entityId: b.id, after: Object.keys(body), ip: ip(c) });
    return c.json({ booking: bookingView(row, { includeTravellers: true, includeInternal: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/:id/payment-link", async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    if (b.status === "HELD") {
      // Staff may re-open the hold for a customer who is paying by link.
      await c.get("db").update(packageBookings).set({ holdExpiresAt: new Date(Date.now() + 24 * 3600_000) }).where(eq(packageBookings.id, b.id));
      b.holdExpiresAt = new Date(Date.now() + 24 * 3600_000);
    }
    return c.json(await createPackagePaymentLink(c.env, c.get("db"), b));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/:id/payments", zValidator("json", z.object({
  amount: z.number().positive().max(100_000_000), note: z.string().trim().min(2).max(300),
})), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    if (b.status === "CANCELLED") throw new PackageError("BOOKING_CANCELLED", "This booking is cancelled", 409);
    const body = c.req.valid("json");
    const due = nextPaymentDue(b);
    const [pay] = await c.get("db").insert(packagePayments).values({
      packageBookingId: b.id, gateway: "MANUAL", kind: due?.kind ?? "BALANCE", amount: body.amount.toFixed(2), currency: b.currency,
      status: "PENDING", note: body.note, performedById: c.get("userId") ?? null,
    }).returning({ id: packagePayments.id });
    const r = await applyPackagePayment(c.env, c.get("db"), pay.id, null);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_PAYMENT_RECORDED", entity: "PackageBooking", entityId: b.id, after: body, ip: ip(c) });
    return c.json({ booking: r.applied ? bookingView(r.booking, { includeInternal: true }) : null });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/:id/cancel", zValidator("json", z.object({
  reason: z.string().trim().min(2).max(500), refundAmount: z.number().min(0).optional(),
})), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const body = c.req.valid("json");
    const r = await cancelPackageBooking(c.env, c.get("db"), b, { reason: body.reason, refundAmount: body.refundAmount });
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_CANCELLED", entity: "PackageBooking", entityId: b.id, after: { reason: body.reason, refundAmount: r.refundAmount }, ip: ip(c) });
    return c.json({ booking: bookingView(r.booking, { includeInternal: true }), refundAmount: r.refundAmount });
  } catch (err) { return packageErrorResponse(c, err); }
});

const dateTargetSchema = z.object({
  departureId: z.string().max(64).optional().nullable(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  priceDifference: z.number().min(-100_000_000).max(100_000_000).optional(),
  note: z.string().trim().max(500).optional(),
});

packageBookingsAdminRoutes.post("/:id/change-date", zValidator("json", dateTargetSchema), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const body = c.req.valid("json");
    const row = await changePackageDate(c.env, c.get("db"), b, { departureId: body.departureId, travelDate: body.travelDate }, { priceDifference: body.priceDifference, note: body.note });
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_DATE_CHANGED", entity: "PackageBooking", entityId: b.id, before: { travelDate: b.travelDate, departureId: b.departureId, totalAmount: b.totalAmount }, after: { travelDate: row.travelDate, departureId: row.departureId, totalAmount: row.totalAmount }, ip: ip(c) });
    return c.json({ booking: bookingView(row, { includeInternal: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/:id/date-change/approve", zValidator("json", dateTargetSchema.pick({ priceDifference: true, note: true })), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const body = c.req.valid("json");
    const row = await approvePackageDateChange(c.env, c.get("db"), b, body);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_DATE_CHANGE_APPROVED", entity: "PackageBooking", entityId: b.id, before: { travelDate: b.travelDate }, after: { travelDate: row.travelDate, totalAmount: row.totalAmount }, ip: ip(c) });
    return c.json({ booking: bookingView(row, { includeInternal: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageBookingsAdminRoutes.post("/:id/date-change/decline", zValidator("json", z.object({ note: z.string().trim().max(500).optional() })), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    const row = await declinePackageDateChange(c.env, c.get("db"), b, c.req.valid("json").note);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_DATE_CHANGE_DECLINED", entity: "PackageBooking", entityId: b.id, before: b.dateChangeRequest, ip: ip(c) });
    return c.json({ booking: bookingView(row, { includeInternal: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

// Permanently delete a cancelled / expired booking (payments go with it; reviews stay, unlinked).
packageBookingsAdminRoutes.delete("/:id", async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    await deletePackageBooking(c.get("db"), b);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_BOOKING_DELETED", entity: "PackageBooking", entityId: b.id, before: bookingView(b, { includeInternal: true }), ip: ip(c) });
    return c.json({ ok: true });
  } catch (err) { return packageErrorResponse(c, err); }
});

// Refunds are paid outside Tripcod (Nomod dashboard, bank, agency wallet); this records it.
packageBookingsAdminRoutes.post("/:id/refund-complete", zValidator("json", z.object({ note: z.string().trim().min(2).max(300) })), async (c) => {
  try {
    const b = await ownBooking(c, c.req.param("id"));
    if (b.paymentStatus !== "REFUND_PENDING") throw new PackageError("NO_REFUND_PENDING", "No refund is pending on this booking", 409);
    const db = c.get("db");
    await db.insert(packagePayments).values({
      packageBookingId: b.id, gateway: "MANUAL", kind: "REFUND", amount: b.refundAmount, currency: b.currency, status: "SUCCESS",
      note: c.req.valid("json").note, performedById: c.get("userId") ?? null,
    });
    const [row] = await db.update(packageBookings).set({ paymentStatus: "REFUNDED", updatedAt: new Date() }).where(eq(packageBookings.id, b.id)).returning();
    await audit(db, { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_REFUND_COMPLETED", entity: "PackageBooking", entityId: b.id, after: { amount: b.refundAmount }, ip: ip(c) });
    return c.json({ booking: bookingView(row, { includeInternal: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

// ── Enquiries ────────────────────────────────────────────────────────────────

export const packageEnquiriesAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

packageEnquiriesAdminRoutes.get("/", async (c) => {
  const status = c.req.query("status");
  const conds = [eq(packageEnquiries.tenantId, c.get("tenantId"))];
  if (status) conds.push(eq(packageEnquiries.status, status as "NEW"));
  const rows = await c.get("db").select({
    enquiry: packageEnquiries, packageTitle: tourPackages.title, packageSlug: tourPackages.slug, assignedTo: users.name,
  }).from(packageEnquiries)
    .leftJoin(tourPackages, eq(tourPackages.id, packageEnquiries.packageId))
    .leftJoin(users, eq(users.id, packageEnquiries.assignedToId))
    .where(and(...conds)).orderBy(desc(packageEnquiries.createdAt)).limit(500);
  return c.json({ enquiries: rows.map((r) => ({ ...r.enquiry, packageTitle: r.packageTitle, packageSlug: r.packageSlug, assignedToName: r.assignedTo })) });
});

packageEnquiriesAdminRoutes.patch("/:id", zValidator("json", z.object({
  status: z.enum(["NEW", "CONTACTED", "QUOTED", "WON", "LOST"]).optional(), notes: z.string().max(5000).nullable().optional(),
  assignToMe: z.boolean().optional(),
})), async (c) => {
  const body = c.req.valid("json");
  const [row] = await c.get("db").update(packageEnquiries).set({
    ...(body.status ? { status: body.status } : {}), ...(body.notes !== undefined ? { notes: body.notes } : {}),
    ...(body.assignToMe && c.get("userId") ? { assignedToId: c.get("userId")! } : {}), updatedAt: new Date(),
  }).where(and(eq(packageEnquiries.id, c.req.param("id")), eq(packageEnquiries.tenantId, c.get("tenantId")))).returning();
  if (!row) return c.json({ error: "Enquiry not found" }, 404);
  return c.json({ enquiry: row });
});

// ── Reviews ──────────────────────────────────────────────────────────────────

export const packageReviewsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

packageReviewsAdminRoutes.get("/", async (c) => {
  const status = c.req.query("status") ?? "PENDING";
  const rows = await c.get("db").select({ review: packageReviews, packageTitle: tourPackages.title })
    .from(packageReviews).leftJoin(tourPackages, eq(tourPackages.id, packageReviews.packageId))
    .where(and(eq(packageReviews.tenantId, c.get("tenantId")), status === "ALL" ? sql`true` : eq(packageReviews.status, status as "PENDING")))
    .orderBy(desc(packageReviews.createdAt)).limit(300);
  return c.json({ reviews: rows.map((r) => ({ ...r.review, packageTitle: r.packageTitle })) });
});

packageReviewsAdminRoutes.post("/", zValidator("json", z.object({
  packageId: z.string(), authorName: z.string().trim().min(2).max(80), rating: z.number().int().min(1).max(5),
  title: z.string().max(120).optional(), body: z.string().trim().min(10).max(2000),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    await ownPackage(c, body.packageId);
    const [row] = await c.get("db").insert(packageReviews).values({ ...body, tenantId: c.get("tenantId"), status: "APPROVED" }).returning();
    background(c, aiHooks.onReviewCreated(c.env, c.get("db"), row.id));
    return c.json({ review: row }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packageReviewsAdminRoutes.patch("/:id", zValidator("json", z.object({ status: z.enum(["PENDING", "APPROVED", "REJECTED"]) })), async (c) => {
  const [row] = await c.get("db").update(packageReviews).set({ status: c.req.valid("json").status })
    .where(and(eq(packageReviews.id, c.req.param("id")), eq(packageReviews.tenantId, c.get("tenantId")))).returning();
  if (!row) return c.json({ error: "Review not found" }, 404);
  return c.json({ review: row });
});

packageReviewsAdminRoutes.delete("/:id", async (c) => {
  await c.get("db").delete(packageReviews).where(and(eq(packageReviews.id, c.req.param("id")), eq(packageReviews.tenantId, c.get("tenantId"))));
  return c.json({ ok: true });
});

// ── Reports ──────────────────────────────────────────────────────────────────

export const packageReportsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

packageReportsAdminRoutes.get("/", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const from = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("from") ?? "") ? c.req.query("from")! : addDays(new Date().toISOString().slice(0, 10), -90);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("to") ?? "") ? c.req.query("to")! : new Date().toISOString().slice(0, 10);
  const inRange = and(eq(packageBookings.tenantId, tenantId), sql`${packageBookings.createdAt}::date BETWEEN ${from}::date AND ${to}::date`);

  const [byPackage, byChannel, byStatus, enquiries, occupancy, outstandingRows] = await Promise.all([
    db.select({
      packageId: packageBookings.packageId, title: packageBookings.packageTitle, currency: packageBookings.currency,
      bookings: sql<number>`count(*) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED'))::int`,
      travellers: sql<number>`coalesce(sum(${packageBookings.paxCount}) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED')), 0)::int`,
      sales: sql<number>`coalesce(sum(${packageBookings.totalAmount}) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED')), 0)::float`,
      collected: sql<number>`coalesce(sum(${packageBookings.paidAmount}), 0)::float`,
      abandoned: sql<number>`count(*) FILTER (WHERE ${packageBookings.status} = 'EXPIRED')::int`,
    }).from(packageBookings).where(inRange).groupBy(packageBookings.packageId, packageBookings.packageTitle, packageBookings.currency),
    db.select({ channel: packageBookings.channel, currency: packageBookings.currency, bookings: sql<number>`count(*)::int`, sales: sql<number>`coalesce(sum(${packageBookings.totalAmount}), 0)::float` })
      .from(packageBookings).where(and(inRange, inArray(packageBookings.status, ["CONFIRMED", "COMPLETED"]))).groupBy(packageBookings.channel, packageBookings.currency),
    db.select({ status: packageBookings.status, n: sql<number>`count(*)::int` }).from(packageBookings).where(inRange).groupBy(packageBookings.status),
    db.select({ status: packageEnquiries.status, n: sql<number>`count(*)::int` }).from(packageEnquiries)
      .where(and(eq(packageEnquiries.tenantId, tenantId), sql`${packageEnquiries.createdAt}::date BETWEEN ${from}::date AND ${to}::date`)).groupBy(packageEnquiries.status),
    db.select({
      departureId: packageDepartures.id, packageTitle: tourPackages.title, startDate: packageDepartures.startDate, status: packageDepartures.status,
      seatsTotal: packageDepartures.seatsTotal, seatsSold: packageDepartures.seatsSold, seatsHeld: packageDepartures.seatsHeld,
    }).from(packageDepartures).innerJoin(tourPackages, eq(tourPackages.id, packageDepartures.packageId))
      .where(and(eq(tourPackages.tenantId, tenantId), sql`${packageDepartures.startDate} >= current_date`, sql`${packageDepartures.startDate} <= current_date + 120`))
      .orderBy(asc(packageDepartures.startDate)).limit(200),
    db.select({ currency: packageBookings.currency, amount: sql<number>`coalesce(sum(${packageBookings.totalAmount} - ${packageBookings.agentCommission} - ${packageBookings.paidAmount}), 0)::float`, n: sql<number>`count(*)::int` })
      .from(packageBookings).where(and(eq(packageBookings.tenantId, tenantId), eq(packageBookings.status, "CONFIRMED"), eq(packageBookings.paymentStatus, "PARTIALLY_PAID")))
      .groupBy(packageBookings.currency),
  ]);
  const views = await db.select({ id: tourPackages.id, views: tourPackages.viewCount }).from(tourPackages).where(eq(tourPackages.tenantId, tenantId));
  const viewBy = new Map(views.map((v) => [v.id, v.views]));
  return c.json({
    range: { from, to },
    byPackage: byPackage.map((r) => ({ ...r, sales: round2(r.sales), collected: round2(r.collected), views: viewBy.get(r.packageId) ?? 0,
      conversionPercent: (viewBy.get(r.packageId) ?? 0) > 0 ? round2(r.bookings * 100 / (viewBy.get(r.packageId) ?? 1)) : null })),
    byChannel: byChannel.map((r) => ({ ...r, sales: round2(r.sales) })),
    byStatus, enquiries,
    occupancy: occupancy.map((d) => ({ ...d, occupancyPercent: d.seatsTotal ? round2(d.seatsSold * 100 / d.seatsTotal) : 0 })),
    outstandingBalances: outstandingRows.map((r) => ({ ...r, amount: round2(r.amount) })),
  });
});
