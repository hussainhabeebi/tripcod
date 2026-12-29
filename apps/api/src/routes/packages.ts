// Public holiday packages API (tripcod.com/holidays). No login needed; a
// signed-in customer's bookings are also linked to their account.
//
//   GET  /api/packages                         search (q, destination, category, month, minNights, maxNights, minPrice, maxPrice, currency, lang, sort, page)
//   GET  /api/packages/media/*                 package images (R2)
//   GET  /api/packages/bookings/:reference?t=  booking page (access token from the confirmation email)
//   POST /api/packages/bookings/:reference/pay pay the deposit / balance / full amount (Nomod)
//   POST /api/packages/bookings/:reference/cancel      cancel under the package's cancellation policy { t, reason? }
//   POST /api/packages/bookings/:reference/date-change ask to move a confirmed booking { t, departureId? | travelDate?, reason? }
//   POST /api/packages/bookings/:reference/review
//   POST /api/packages/enquiries               general holiday enquiry
//   GET  /api/packages/:slug                   detail
//   POST /api/packages/:slug/quote             server-priced quote
//   POST /api/packages/:slug/book              hold seats, create booking, return payment link
//   POST /api/packages/:slug/enquire           enquiry for this package (custom quote)

import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { packageBookings, packageEnquiries, packageReviews, tourPackages } from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import {
  PackageError, approvedReviews, bookingView, quoteFor, createPackageBooking, createPackagePaymentLink,
  detailView, loadPackage, searchPackages, CURRENCIES,
} from "../lib/packages.js";
import { aiHooks } from "../lib/package-ai-hooks.js";
import { verifyTurnstile } from "../lib/cf-ai.js";
import { optionalCustomerId } from "../lib/optional-customer.js";
import { checkBookingNomodPayments } from "../lib/package-nomod.js";
import { customerCancelPackage, customerPackageActions, requestPackageDateChange } from "../lib/package-changes.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const packagePublicRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

// ── Shared validation (also used by the partner and agent APIs) ──────────────

export const roomSchema = z.object({
  roomType: z.enum(["SINGLE", "TWIN", "TRIPLE"]),
  adults: z.number().int().min(1).max(3),
  childrenWithBed: z.number().int().min(0).max(2).default(0),
  childrenNoBed: z.number().int().min(0).max(2).default(0),
  infants: z.number().int().min(0).max(2).default(0),
});

export const quoteSchema = z.object({
  currency: z.enum(CURRENCIES).optional(),
  departureId: z.string().max(64).optional().nullable(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  rooms: z.array(roomSchema).min(1).max(10),
  addons: z.array(z.object({ addonId: z.string().max(64), quantity: z.number().int().min(1).max(20).optional() })).max(20).optional(),
  paymentPlan: z.enum(["FULL", "DEPOSIT"]).optional(),
  promoCode: z.string().trim().max(40).optional().nullable(),
  hotelTier: z.string().trim().max(40).optional().nullable(),
});

export const travellerSchema = z.object({
  type: z.enum(["ADULT", "CHILD", "INFANT"]),
  title: z.string().max(12).optional(),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  gender: z.enum(["M", "F"]).optional(),
  nationality: z.string().length(2).optional(),
  passportNumber: z.string().max(30).optional(),
  passportExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(7).max(24),
});

export const enquirySchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(7).max(24),
  travelMonth: z.string().max(20).optional(),
  adults: z.number().int().min(1).max(200).default(2),
  children: z.number().int().min(0).max(100).default(0),
  budget: z.string().max(80).optional(),
  message: z.string().max(2000).optional(),
  turnstileToken: z.string().max(2048).optional(),
});

// Turnstile (when TURNSTILE_SECRET_KEY is set) on public forms that create records.
export async function requireHuman(c: Ctx, token: string | undefined) {
  const ok = await verifyTurnstile(c.env, token, c.req.header("cf-connecting-ip"));
  if (!ok) throw new PackageError("HUMAN_CHECK_FAILED", "Please complete the security check and try again", 403);
}

// Runs a hook after the response without delaying it.
export function background(c: Ctx, p: Promise<unknown>) {
  try { c.executionCtx.waitUntil(p.catch((e) => console.error("[packages] background", e))); } catch { void p.catch(() => {}); }
}

export function packageErrorResponse(c: Ctx, err: unknown) {
  if (err instanceof PackageError) return c.json({ error: err.message, code: err.code }, err.status);
  throw err;
}

export function currencyOf(c: Ctx, requested?: string | null) {
  const cur = (requested ?? "").toUpperCase();
  if ((CURRENCIES as readonly string[]).includes(cur)) return cur;
  const def = c.get("tenant")?.defaultCurrency ?? "INR";
  return (CURRENCIES as readonly string[]).includes(def) ? def : "INR";
}

const num = (v: string | undefined) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

export function searchQuery(c: Ctx) {
  const q = c.req.query();
  return {
    q: q.q?.trim() || undefined, destination: q.destination?.trim() || undefined, category: q.category?.trim() || undefined,
    month: q.month || undefined, minNights: num(q.minNights), maxNights: num(q.maxNights), minPrice: num(q.minPrice), maxPrice: num(q.maxPrice),
    currency: currencyOf(c, q.currency), lang: q.lang || null, featured: q.featured === "true",
    sort: (["recommended", "price_asc", "price_desc", "duration"].includes(q.sort ?? "") ? q.sort : "recommended") as "recommended",
    page: num(q.page), pageSize: num(q.pageSize),
  };
}

// ── Search & media ───────────────────────────────────────────────────────────

packagePublicRoutes.get("/", async (c) => {
  const result = await searchPackages(c.get("db"), c.get("tenantId"), "B2C", searchQuery(c));
  c.header("Cache-Control", "public, max-age=60");
  return c.json(result);
});

packagePublicRoutes.get("/media/*", async (c) => {
  const key = c.req.path.replace(/^.*\/media\//, "");
  if (!/^packages\/[\w-]+\/[\w-]+\/[\w.-]+$/.test(key)) return c.json({ error: "Not found" }, 404);
  const obj = await c.env.PUBLIC_ASSETS_R2.get(key);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as BodyInit, {
    headers: { "Content-Type": obj.httpMetadata?.contentType ?? "image/jpeg", "Cache-Control": "public, max-age=604800, immutable" },
  });
});

// ── Customer booking page (reference + access token) ─────────────────────────

async function bookingByToken(c: Ctx, reference: string, token: string | undefined) {
  if (!token || token.length < 20) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  const [b] = await c.get("db").select().from(packageBookings)
    .where(and(eq(packageBookings.reference, reference.toUpperCase()), eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.accessToken, token)))
    .limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

packagePublicRoutes.get("/bookings/:reference", async (c) => {
  try {
    let b = await bookingByToken(c, c.req.param("reference"), c.req.query("t"));
    // Back from Nomod (or still unpaid): confirm with Nomod in case its webhook hasn't arrived.
    if (b.status === "HELD" || b.status === "EXPIRED" || b.paymentStatus === "PARTIALLY_PAID") {
      const r = await checkBookingNomodPayments(c.env, c.get("db"), b).catch((e) => { console.error("[packages] Nomod check", e); return []; });
      if (r.some((x) => x.outcome === "PAID")) b = await bookingByToken(c, c.req.param("reference"), c.req.query("t"));
    }
    const [pkg] = await c.get("db").select({ slug: tourPackages.slug, heroImage: tourPackages.heroImage, inclusions: tourPackages.inclusions, cancellationPolicy: tourPackages.cancellationPolicy })
      .from(tourPackages).where(eq(tourPackages.id, b.packageId)).limit(1);
    c.header("Cache-Control", "no-store");
    return c.json({ booking: bookingView(b, { includeTravellers: true }), package: pkg ?? null, actions: customerPackageActions(b, pkg?.cancellationPolicy ?? [], b) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/bookings/:reference/pay", zValidator("json", z.object({ t: z.string().min(20).max(100) })), async (c) => {
  try {
    const b = await bookingByToken(c, c.req.param("reference"), c.req.valid("json").t);
    return c.json(await createPackagePaymentLink(c.env, c.get("db"), b));
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/bookings/:reference/cancel", zValidator("json", z.object({
  t: z.string().min(20).max(100), reason: z.string().trim().max(500).optional(),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    const b = await bookingByToken(c, c.req.param("reference"), body.t);
    const r = await customerCancelPackage(c.env, c.get("db"), b, body.reason);
    return c.json({ booking: bookingView(r.booking, { includeTravellers: true }), refundAmount: r.refundAmount, refundPercent: r.refundPercent });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/bookings/:reference/date-change", zValidator("json", z.object({
  t: z.string().min(20).max(100),
  departureId: z.string().max(64).optional().nullable(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  reason: z.string().trim().max(500).optional(),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    const b = await bookingByToken(c, c.req.param("reference"), body.t);
    const row = await requestPackageDateChange(c.env, c.get("db"), b, { departureId: body.departureId, travelDate: body.travelDate }, body.reason);
    return c.json({ booking: bookingView(row, { includeTravellers: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/bookings/:reference/review", zValidator("json", z.object({
  t: z.string().min(20).max(100), rating: z.number().int().min(1).max(5), title: z.string().max(120).optional(), body: z.string().trim().min(10).max(2000),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    const b = await bookingByToken(c, c.req.param("reference"), body.t);
    if (!["CONFIRMED", "COMPLETED"].includes(b.status)) throw new PackageError("REVIEW_NOT_ALLOWED", "You can review a holiday once it is booked", 403);
    const [existing] = await c.get("db").select({ id: packageReviews.id }).from(packageReviews).where(eq(packageReviews.packageBookingId, b.id)).limit(1);
    if (existing) throw new PackageError("REVIEW_EXISTS", "You have already reviewed this holiday", 409);
    const [review] = await c.get("db").insert(packageReviews).values({
      tenantId: b.tenantId, packageId: b.packageId, packageBookingId: b.id, authorName: b.contactName.split(" ")[0] ?? b.contactName,
      rating: body.rating, title: body.title ?? null, body: body.body, status: "PENDING", verified: true,
    }).returning({ id: packageReviews.id });
    background(c, aiHooks.onReviewCreated(c.env, c.get("db"), review.id));
    return c.json({ ok: true, message: "Thank you! Your review will appear once our team has checked it." }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/enquiries", zValidator("json", enquirySchema.extend({ packageId: z.string().max(64).optional() })), async (c) => {
  const { turnstileToken, ...body } = c.req.valid("json");
  try { await requireHuman(c, turnstileToken); } catch (err) { return packageErrorResponse(c, err); }
  let packageId: string | null = null;
  if (body.packageId) {
    const [p] = await c.get("db").select({ id: tourPackages.id }).from(tourPackages)
      .where(and(eq(tourPackages.id, body.packageId), eq(tourPackages.tenantId, c.get("tenantId")))).limit(1);
    packageId = p?.id ?? null;
  }
  const [row] = await c.get("db").insert(packageEnquiries).values({ ...body, packageId, tenantId: c.get("tenantId"), source: "WEB" }).returning({ id: packageEnquiries.id });
  background(c, aiHooks.onEnquiryCreated(c.env, c.get("db"), row.id));
  return c.json({ ok: true, enquiryId: row.id, message: "Thanks! Our holiday team will contact you within one working day." }, 201);
});

// ── Package detail, quote, book, enquire ─────────────────────────────────────

packagePublicRoutes.get("/:slug", async (c) => {
  try {
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2C");
    const reviews = await approvedReviews(c.get("db"), loaded.pkg.id);
    c.executionCtx.waitUntil(c.get("db").update(tourPackages).set({ viewCount: sql`${tourPackages.viewCount} + 1` }).where(eq(tourPackages.id, loaded.pkg.id)).then(() => {}, () => {}));
    c.header("Cache-Control", "public, max-age=30");
    return c.json(detailView(loaded, { currency: currencyOf(c, c.req.query("currency")), lang: c.req.query("lang"), audience: "B2C", reviews }));
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/:slug/quote", zValidator("json", quoteSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2C");
    const { agentCommission: _a, agentNetAmount: _n, ...quote } = await quoteFor(c.get("db"), c.get("tenantId"), loaded, { ...body, currency: currencyOf(c, body.currency) });
    return c.json(quote);
  } catch (err) { return packageErrorResponse(c, err); }
});

const bookSchema = quoteSchema.extend({
  contact: contactSchema,
  travellers: z.array(travellerSchema).max(40).optional(),
  specialRequests: z.string().max(1000).optional(),
  nationality: z.string().length(2).optional(),
  affiliateCode: z.string().max(40).optional(),
  marketingOptIn: z.boolean().optional(),
  consent: z.boolean().optional(),   // terms + privacy notice accepted (the website sends true)
  turnstileToken: z.string().max(2048).optional(),
});

packagePublicRoutes.post("/:slug/book", zValidator("json", bookSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const db = c.get("db");
    await requireHuman(c, body.turnstileToken);
    const loaded = await loadPackage(db, c.get("tenantId"), c.req.param("slug"), "B2C");
    const { booking } = await createPackageBooking(db, {
      tenantId: c.get("tenantId"), loaded, channel: "B2C_WEB",
      quoteInput: { ...body, currency: currencyOf(c, body.currency) },
      contact: body.contact, travellers: body.travellers, specialRequests: body.specialRequests,
      userId: await optionalCustomerId(c),
      nationality: body.nationality, affiliateCode: body.affiliateCode, marketingOptIn: body.marketingOptIn, consent: body.consent,
    });
    let payment: Awaited<ReturnType<typeof createPackagePaymentLink>> | null = null;
    let paymentError: string | null = null;
    try { payment = await createPackagePaymentLink(c.env, db, booking); }
    catch (err) { paymentError = err instanceof PackageError ? err.message : "Could not start the payment"; }
    return c.json({
      booking: bookingView(booking),
      accessToken: booking.accessToken,
      bookingUrl: `/holidays/booking/${booking.reference}?t=${booking.accessToken}`,
      payment, paymentError,
    }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packagePublicRoutes.post("/:slug/enquire", zValidator("json", enquirySchema), async (c) => {
  try {
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2C");
    const { turnstileToken, ...body } = c.req.valid("json");
    await requireHuman(c, turnstileToken);
    const [row] = await c.get("db").insert(packageEnquiries).values({ ...body, packageId: loaded.pkg.id, tenantId: c.get("tenantId"), source: "WEB" }).returning({ id: packageEnquiries.id });
    background(c, aiHooks.onEnquiryCreated(c.env, c.get("db"), row.id));
    return c.json({ ok: true, enquiryId: row.id, message: "Thanks! Our holiday team will contact you within one working day." }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});
