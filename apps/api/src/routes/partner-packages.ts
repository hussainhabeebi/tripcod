// Partner Packages API v1 — server-to-server search, booking and payment for
// tour packages. Separate from the flight partner API; keys need the
// `packages` scope. Full reference: apps/api/PACKAGES_API.md.
//
//   GET  /api/partner/v1/packages                                   search
//   GET  /api/partner/v1/packages/bookings/:reference                status (Tripcod reference or your externalReference)
//   POST /api/partner/v1/packages/bookings/:reference/payment-link   hosted payment link for the next amount due
//   POST /api/partner/v1/packages/bookings/:reference/cancel
//   POST /api/partner/v1/packages/enquiries                         custom-quote request
//   GET  /api/partner/v1/packages/:slug                             detail
//   GET  /api/partner/v1/packages/:slug/departures                  live seat availability
//   POST /api/partner/v1/packages/:slug/quote
//   POST /api/partner/v1/packages/:slug/bookings                    hold seats + (optionally) payment link

import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, eq, or } from "drizzle-orm";
import { packageBookings, packageEnquiries } from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import { requirePartnerScope } from "../middleware/partner-api-key.js";
import {
  PackageError, bookingView, cancelPackageBooking, createPackageBooking, createPackagePaymentLink,
  departureView, detailView, expireHolds, loadPackage, searchPackages, quoteFor,
} from "../lib/packages.js";
import { background, contactSchema, currencyOf, enquirySchema, packageErrorResponse, quoteSchema, searchQuery, travellerSchema } from "./packages.js";
import { aiHooks } from "../lib/package-ai-hooks.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const PARTNER_HOLD_MINUTES = 60;

export const partnerPackageRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
partnerPackageRoutes.use("*", requirePartnerScope("packages"));

function stripAgentFields<T extends { agentCommission: number; agentNetAmount: number }>(q: T) {
  const { agentCommission: _a, agentNetAmount: _n, ...rest } = q;
  return rest;
}

// A partner only ever sees bookings made with its own key.
async function ownedBooking(c: Ctx, reference: string) {
  if (!REFERENCE_PATTERN.test(reference)) throw new PackageError("REFERENCE_INVALID", "Invalid reference", 400);
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")),
    eq(packageBookings.partnerApiKeyId, c.get("partnerApiKeyId")!),
    or(eq(packageBookings.reference, reference.toUpperCase()), eq(packageBookings.externalReference, reference)),
  )).limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

partnerPackageRoutes.get("/", async (c) => {
  const result = await searchPackages(c.get("db"), c.get("tenantId"), "API", searchQuery(c));
  c.header("Cache-Control", "no-store");
  return c.json(result);
});

// ── Bookings ─────────────────────────────────────────────────────────────────

partnerPackageRoutes.get("/bookings/:reference", async (c) => {
  try {
    await expireHolds(c.get("db"));
    const b = await ownedBooking(c, c.req.param("reference"));
    return c.json({ booking: bookingView(b, { includeTravellers: true }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

const paymentLinkSchema = z.object({ returnUrl: z.string().url().optional(), cancelUrl: z.string().url().optional() });

partnerPackageRoutes.post("/bookings/:reference/payment-link", async (c) => {
  try {
    const b = await ownedBooking(c, c.req.param("reference"));
    // The body is optional: no body (or {}) uses the URLs given at booking time.
    const parsed = paymentLinkSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "returnUrl and cancelUrl must be valid URLs", code: "INVALID_REQUEST" }, 400);
    const body = parsed.data;
    const payment = await createPackagePaymentLink(c.env, c.get("db"), b, { successUrl: body.returnUrl, failureUrl: body.cancelUrl });
    return c.json({ reference: b.reference, payment }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

partnerPackageRoutes.post("/bookings/:reference/cancel", zValidator("json", z.object({ reason: z.string().min(2).max(500) })), async (c) => {
  try {
    const b = await ownedBooking(c, c.req.param("reference"));
    // Partners may release an unpaid hold; paid bookings are cancelled by the Tripcod team.
    if (b.status !== "HELD") throw new PackageError("CANCEL_NEEDS_SUPPORT", "Paid bookings are cancelled by Tripcod support so the refund can be agreed", 409);
    const result = await cancelPackageBooking(c.env, c.get("db"), b, { reason: `Partner: ${c.req.valid("json").reason}`, refundAmount: 0 });
    return c.json({ booking: bookingView(result.booking) });
  } catch (err) { return packageErrorResponse(c, err); }
});

partnerPackageRoutes.post("/enquiries", zValidator("json", enquirySchema.extend({ packageSlug: z.string().max(100).optional() })), async (c) => {
  try {
    const { packageSlug, turnstileToken: _t, ...body } = c.req.valid("json");
    const packageId = packageSlug ? (await loadPackage(c.get("db"), c.get("tenantId"), packageSlug, "API")).pkg.id : null;
    const [row] = await c.get("db").insert(packageEnquiries).values({
      ...body, packageId, tenantId: c.get("tenantId"), source: "PARTNER_API",
      notes: `Partner: ${c.get("partnerName") ?? "API"}`,
    }).returning({ id: packageEnquiries.id });
    background(c, aiHooks.onEnquiryCreated(c.env, c.get("db"), row.id));
    return c.json({ enquiryId: row.id, status: "NEW" }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

// ── Package detail, departures, quote, book ──────────────────────────────────

partnerPackageRoutes.get("/:slug", async (c) => {
  try {
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "API");
    return c.json(detailView(loaded, { currency: currencyOf(c, c.req.query("currency")), lang: c.req.query("lang"), audience: "API" }));
  } catch (err) { return packageErrorResponse(c, err); }
});

partnerPackageRoutes.get("/:slug/departures", async (c) => {
  try {
    await expireHolds(c.get("db"));
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "API");
    const today = new Date().toISOString().slice(0, 10);
    return c.json({
      packageId: loaded.pkg.id, type: loaded.pkg.type,
      departures: loaded.departures.filter((d) => d.startDate >= today).map((d) => departureView(d, loaded.pkg)),
    });
  } catch (err) { return packageErrorResponse(c, err); }
});

partnerPackageRoutes.post("/:slug/quote", zValidator("json", quoteSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "API");
    return c.json(stripAgentFields(await quoteFor(c.get("db"), c.get("tenantId"), loaded, { ...body, currency: currencyOf(c, body.currency) })));
  } catch (err) { return packageErrorResponse(c, err); }
});

const partnerBookSchema = quoteSchema.extend({
  externalReference: z.string().regex(REFERENCE_PATTERN),
  contact: contactSchema,
  travellers: z.array(travellerSchema).max(40).optional(),
  specialRequests: z.string().max(1000).optional(),
  nationality: z.string().length(2).optional(),
  affiliateCode: z.string().max(40).optional(),
  createPaymentLink: z.boolean().default(true),
  returnUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
});

partnerPackageRoutes.post("/:slug/bookings", zValidator("json", partnerBookSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const db = c.get("db");
    const apiKeyId = c.get("partnerApiKeyId")!;

    // Idempotent on externalReference: a retry returns the booking already made.
    const [existing] = await db.select().from(packageBookings).where(and(
      eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.partnerApiKeyId, apiKeyId),
      eq(packageBookings.externalReference, body.externalReference),
    )).limit(1);
    if (existing) {
      return c.json({ booking: bookingView(existing, { includeTravellers: true }), duplicate: true }, 200);
    }

    const loaded = await loadPackage(db, c.get("tenantId"), c.req.param("slug"), "API");
    const { booking } = await createPackageBooking(db, {
      tenantId: c.get("tenantId"), loaded, channel: "PARTNER_API",
      quoteInput: { ...body, currency: currencyOf(c, body.currency) },
      contact: body.contact, travellers: body.travellers, specialRequests: body.specialRequests,
      partnerApiKeyId: apiKeyId, externalReference: body.externalReference,
      returnUrl: body.returnUrl ?? null, cancelUrl: body.cancelUrl ?? null, holdMinutes: PARTNER_HOLD_MINUTES,
      nationality: body.nationality, affiliateCode: body.affiliateCode, consent: true,   // partner collects consent on its own site
    });

    let payment: Awaited<ReturnType<typeof createPackagePaymentLink>> | null = null;
    let paymentError: { code: string; message: string } | null = null;
    if (body.createPaymentLink) {
      try { payment = await createPackagePaymentLink(c.env, db, booking); }
      catch (err) { paymentError = err instanceof PackageError ? { code: err.code, message: err.message } : { code: "PAYMENT_LINK_FAILED", message: "Could not create the payment link" }; }
    }
    return c.json({ booking: bookingView(booking, { includeTravellers: true }), payment, paymentError }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});
