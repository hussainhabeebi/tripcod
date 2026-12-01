// Package operations endpoints: documents, waitlist, privacy, Stripe,
// visa check, display currencies, events, promo codes, affiliates, settings.
//   /api/packages/ops/*        public (website; booking access token where needed)
//   /api/admin/package-ops/*   admin
//   /webhooks/stripe-packages  Stripe webhook

import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  packageAddons, packageAffiliates, packageBookings, packageDepartures, packageEvents, packagePayments,
  packagePromoCodes, packageWaitlist, tourPackages,
} from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import { audit } from "../lib/agent-program.js";
import { aiRateLimit } from "../lib/cf-ai.js";
import { getFx } from "../lib/fx.js";
import {
  CURRENCIES, PackageError, applyPackagePayment, bookingView, customerBookingUrl, departureView, loadPackage,
  nextPaymentDue, promoProblem, resolvePromo, round2, type PackageBookingRow,
} from "../lib/packages.js";
import {
  DEFAULT_PACKAGE_OPS_SETTINGS, allocateRooms, anonymiseProblem, getPackageOpsSettings, invoiceBreakdown,
  packageForDocs, recordEvent, savePackageOpsSettings, toCsv, todayIso, travellerName,
} from "../lib/package-ops.js";
import { DOC_KINDS, renderDocument, type DocKind } from "../lib/package-docs.js";
import { createCheckoutSession, stripeConfigured, verifyStripeSignature } from "../lib/stripe.js";
import { packageErrorResponse, requireHuman } from "./packages.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ip = (c: Ctx) => c.req.header("cf-connecting-ip") ?? null;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// package_payments.gateway is a text column; its TS union does not list STRIPE yet.
const STRIPE_GATEWAY = "STRIPE" as unknown as "NOMOD";

export const packageOpsPublicRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageOpsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const stripePackagesWebhook = new Hono<{ Bindings: Env; Variables: Variables }>();

async function bookingByToken(c: Ctx, reference: string, token: string | undefined | null) {
  if (!token || token.length < 20) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.reference, reference.toUpperCase()), eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.accessToken, token),
  )).limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

async function adminBooking(c: Ctx, id: string) {
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")), sql`(${packageBookings.id} = ${id} OR ${packageBookings.reference} = ${id.toUpperCase()})`,
  )).limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

async function docResponse(c: Ctx, b: PackageBookingRow, kind: DocKind, admin: boolean) {
  if (!admin && kind === "voucher" && !["CONFIRMED", "COMPLETED"].includes(b.status)) {
    throw new PackageError("VOUCHER_NOT_READY", "The voucher is available once your booking is confirmed", 409);
  }
  if (!admin && b.anonymizedAt) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  const db = c.get("db");
  const [{ pkg, days }, payments, settings] = await Promise.all([
    packageForDocs(db, b.packageId),
    db.select().from(packagePayments).where(eq(packagePayments.packageBookingId, b.id)).orderBy(asc(packagePayments.createdAt)),
    getPackageOpsSettings(c.env, b.tenantId),
  ]);
  return new Response(renderDocument(kind, { booking: b, pkg, days, payments, settings }), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" },
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Public
// ════════════════════════════════════════════════════════════════════════════

packageOpsPublicRoutes.get("/docs/:reference/:kind", async (c) => {
  try {
    const kind = c.req.param("kind") as DocKind;
    if (!DOC_KINDS.includes(kind)) return c.json({ error: "Unknown document", code: "DOC_KIND_INVALID" }, 404);
    const b = await bookingByToken(c, c.req.param("reference"), c.req.query("t"));
    return await docResponse(c, b, kind, false);
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsPublicRoutes.get("/payment-options", async (c) => {
  const raw = await c.env.TENANT_CACHE_KV.get(`admin_settings:${c.get("tenantId")}:payments`).catch(() => null);
  let s: Record<string, any> | null = null;
  try { s = raw ? JSON.parse(raw) : null; } catch {}
  return c.json({ nomod: Boolean(s?.nomod?.enabled && (s.nomod.apiKey || c.env.NOMOD_API_KEY)), stripe: stripeConfigured(c.env) });
});

async function stripeLinkFor(c: Ctx, b: PackageBookingRow) {
  if (!stripeConfigured(c.env)) throw new PackageError("STRIPE_NOT_CONFIGURED", "Card payments via Stripe are not available right now", 503);
  const due = nextPaymentDue(b);
  if (!due) throw new PackageError("NOTHING_DUE", "Nothing is due on this booking", 409);
  if (b.status === "EXPIRED" || (b.status === "HELD" && b.holdExpiresAt && b.holdExpiresAt.getTime() < Date.now())) {
    throw new PackageError("BOOKING_EXPIRED", "The seat hold has expired. Please book again.", 410);
  }
  const db = c.get("db");
  // Re-use a recent unpaid session for the same amount.
  const [pending] = await db.select().from(packagePayments).where(and(
    eq(packagePayments.packageBookingId, b.id), eq(packagePayments.gateway, STRIPE_GATEWAY), eq(packagePayments.status, "PENDING"),
    eq(packagePayments.amount, due.amount.toFixed(2)), gte(packagePayments.createdAt, new Date(Date.now() - 20 * 60_000)),
  )).orderBy(desc(packagePayments.createdAt)).limit(1);
  if (pending?.paymentUrl) return { paymentId: pending.id, paymentUrl: pending.paymentUrl, amount: due.amount, currency: b.currency, kind: due.kind, gateway: "STRIPE" as const };

  const back = customerBookingUrl(b);
  const session = await createCheckoutSession(c.env.STRIPE_SECRET_KEY!, {
    amount: due.amount, currency: b.currency, name: `${b.packageTitle} (${b.reference})`,
    description: `Holiday ${due.kind.toLowerCase()}, travel ${b.travelDate}`,
    successUrl: b.returnUrl || `${back}&payment=success`, cancelUrl: b.cancelUrl || `${back}&payment=failed`,
    clientReferenceId: b.reference, customerEmail: b.anonymizedAt ? null : b.contactEmail,
    metadata: { packageBookingId: b.id, reference: b.reference, kind: due.kind },
  }, `pkg:${b.id}:${due.kind}:${num(b.paidAmount)}:${Math.floor(Date.now() / 600_000)}`).catch((err) => {
    console.error("[package-ops] Stripe session", err);
    throw new PackageError("PAYMENT_LINK_FAILED", "Could not start the card payment. Please try again.", 502);
  });
  const [row] = await db.insert(packagePayments).values({
    packageBookingId: b.id, gateway: STRIPE_GATEWAY, kind: due.kind, gatewayOrderId: session.id, paymentUrl: session.url,
    amount: due.amount.toFixed(2), currency: b.currency, status: "PENDING",
  }).returning({ id: packagePayments.id });
  if (b.status === "HELD") {
    await db.update(packageBookings).set({ holdExpiresAt: sql`GREATEST(${packageBookings.holdExpiresAt}, now() + interval '30 minutes')`, updatedAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), eq(packageBookings.status, "HELD")));
  }
  return { paymentId: row.id, paymentUrl: session.url, amount: due.amount, currency: b.currency, kind: due.kind, gateway: "STRIPE" as const };
}

packageOpsPublicRoutes.post("/bookings/:reference/pay-stripe", zValidator("json", z.object({ t: z.string().min(20).max(100) })), async (c) => {
  try {
    const b = await bookingByToken(c, c.req.param("reference"), c.req.valid("json").t);
    return c.json(await stripeLinkFor(c, b));
  } catch (err) { return packageErrorResponse(c, err); }
});

// Waitlist for a sold-out departure.
packageOpsPublicRoutes.post("/waitlist", zValidator("json", z.object({
  slug: z.string().max(100), departureId: z.string().max(64), name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200), phone: z.string().trim().min(7).max(24).optional(),
  pax: z.number().int().min(1).max(40), turnstileToken: z.string().max(2048).optional(),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    await requireHuman(c, body.turnstileToken);
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), body.slug, "B2C");
    const dep = loaded.departures.find((d) => d.id === body.departureId);
    if (!dep) throw new PackageError("DEPARTURE_NOT_FOUND", "Departure not found", 404);
    const view = departureView(dep, loaded.pkg);
    if (view.availability === "CLOSED") throw new PackageError("DEPARTURE_CLOSED", "This departure is closed", 409);
    if (view.seatsLeft >= body.pax) throw new PackageError("SEATS_AVAILABLE", "Seats are available on this date, so you can book now", 409);
    const email = body.email.toLowerCase();
    const [existing] = await c.get("db").select({ id: packageWaitlist.id }).from(packageWaitlist).where(and(
      eq(packageWaitlist.departureId, dep.id), eq(packageWaitlist.email, email), eq(packageWaitlist.status, "WAITING"),
    )).limit(1);
    if (existing) return c.json({ ok: true, waitlistId: existing.id, duplicate: true, message: "You are already on the waitlist for this date." });
    const [row] = await c.get("db").insert(packageWaitlist).values({
      tenantId: c.get("tenantId"), packageId: loaded.pkg.id, departureId: dep.id, name: body.name, email, phone: body.phone ?? null, pax: body.pax,
    }).returning({ id: packageWaitlist.id });
    return c.json({ ok: true, waitlistId: row.id, message: "You're on the waitlist. We'll email you as soon as seats open up." }, 201);
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsPublicRoutes.post("/promo/check", zValidator("json", z.object({
  code: z.string().trim().min(2).max(40), slug: z.string().max(100), currency: z.enum(CURRENCIES), pax: z.number().int().min(1).max(200), amount: z.number().min(0).optional(),
})), async (c) => {
  const body = c.req.valid("json");
  if (!(await aiRateLimit(c.env, `promo:${ip(c) ?? "x"}`, 60))) return c.json({ error: "Too many attempts. Please try again later.", code: "RATE_LIMITED" }, 429);
  try {
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), body.slug, "B2C");
    const promo = await resolvePromo(c.get("db"), c.get("tenantId"), body.code);
    const problem = promo ? promoProblem(promo, { packageId: loaded.pkg.id, currency: body.currency, pax: body.pax, amount: body.amount ?? Number.MAX_SAFE_INTEGER }) : "This promo code is not valid";
    if (problem || !promo) return c.json({ valid: false, message: problem ?? "This promo code is not valid" });
    return c.json({
      valid: true, code: promo.code, message: promo.description || "Promo code applied",
      discountType: promo.discountType, value: num(promo.value), currency: promo.currency ?? null,
    });
  } catch (err) {
    if (err instanceof PackageError && err.code === "PROMO_INVALID") return c.json({ valid: false, message: err.message });
    return packageErrorResponse(c, err);
  }
});

packageOpsPublicRoutes.post("/events", zValidator("json", z.object({
  type: z.enum(["VIEW", "QUOTE", "BOOK_START", "ENQUIRY"]), slug: z.string().max(100).optional(),
  sessionId: z.string().regex(/^[\w-]{8,64}$/), ref: z.string().max(40).optional(),
})), async (c) => {
  const body = c.req.valid("json");
  if (!(await aiRateLimit(c.env, `events:${ip(c) ?? "x"}`, 600))) return c.json({ ok: false }, 429);
  let packageId: string | null = null;
  if (body.slug) {
    const [p] = await c.get("db").select({ id: tourPackages.id }).from(tourPackages)
      .where(and(eq(tourPackages.tenantId, c.get("tenantId")), eq(tourPackages.slug, body.slug))).limit(1);
    packageId = p?.id ?? null;
  }
  const ref = body.ref?.trim().toUpperCase();
  await recordEvent(c.get("db"), {
    tenantId: c.get("tenantId"), packageId, type: body.type, sessionId: body.sessionId,
    affiliateCode: ref && /^[A-Z0-9_-]{2,40}$/.test(ref) ? ref : null,
  });
  return c.json({ ok: true }, 202);
});

packageOpsPublicRoutes.get("/visa/:slug", async (c) => {
  try {
    const nat = (c.req.query("nationality") ?? "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(nat)) return c.json({ error: "Give nationality as a 2-letter country code", code: "NATIONALITY_INVALID" }, 400);
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2C");
    const rule = (loaded.pkg.visaRules ?? []).find((r) => r.nationalities.includes(nat));
    c.header("Cache-Control", "public, max-age=300");
    if (rule) return c.json({ nationality: nat, requirement: rule.requirement, note: rule.note ?? null, includedInPackage: Boolean(rule.includedInPackage) });
    return c.json({
      nationality: nat, requirement: "CHECK", includedInPackage: false,
      note: loaded.pkg.visaDefaultNote || "Please check the entry requirements for your passport with our team before booking.",
    });
  } catch (err) { return packageErrorResponse(c, err); }
});

const FX_LIST = ["INR", "AED", "USD", "SAR", "QAR", "KWD", "OMR", "BHD", "EUR", "GBP"] as const;
packageOpsPublicRoutes.get("/fx", async (c) => {
  const base = (c.req.query("base") ?? "INR").toUpperCase();
  if (!(CURRENCIES as readonly string[]).includes(base)) return c.json({ error: "base must be INR, AED or USD", code: "BASE_INVALID" }, 400);
  const fx = await getFx(c.env, c.get("tenantId"), c.executionCtx).catch(() => null);
  const inrPer = (cur: string): number | null => cur === "INR" ? 1 : ((fx?.rates as Record<string, number | null> | undefined)?.[cur] ?? null);
  const baseInr = inrPer(base);
  const rates: Record<string, number | null> = {};
  for (const cur of FX_LIST) {
    const x = inrPer(cur);
    rates[cur] = baseInr && x ? Math.round((baseInr / x) * 1e6) / 1e6 : null;   // units of `cur` per 1 `base`
  }
  c.header("Cache-Control", "public, max-age=900");
  return c.json({
    base, rates, updatedAt: fx?.autoUpdatedAt ?? null,
    disclaimer: `Approximate conversion for display only. You will be charged in ${base}; your bank sets the final exchange rate.`,
  });
});

// Privacy (GDPR / India DPDP).
packageOpsPublicRoutes.get("/privacy/:reference/export", async (c) => {
  try {
    const b = await bookingByToken(c, c.req.param("reference"), c.req.query("t"));
    c.header("Content-Disposition", `attachment; filename="tripcod-${b.reference}-data.json"`);
    c.header("Cache-Control", "no-store");
    return c.json({
      exportedAt: new Date().toISOString(),
      booking: { ...bookingView(b, { includeTravellers: true }), marketingOptIn: b.marketingOptIn, consentAt: b.consentAt, anonymizedAt: b.anonymizedAt },
    });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsPublicRoutes.post("/privacy/:reference/delete", zValidator("json", z.object({ t: z.string().min(20).max(100), confirm: z.literal(true) })), async (c) => {
  try {
    const b = await bookingByToken(c, c.req.param("reference"), c.req.valid("json").t);
    const problem = anonymiseProblem(b);
    if (problem) throw new PackageError("CANNOT_DELETE_YET", problem, 409);
    await c.get("db").update(packageBookings).set({
      contactName: "Deleted customer", contactEmail: `deleted+${b.id}@invalid.tripcod.com`, contactPhone: "",
      travellers: [], specialRequests: null, nationality: null, marketingOptIn: false, anonymizedAt: new Date(), updatedAt: new Date(),
    }).where(eq(packageBookings.id, b.id));
    await c.get("db").delete(packageWaitlist).where(and(eq(packageWaitlist.tenantId, b.tenantId), eq(packageWaitlist.email, b.contactEmail)));
    await audit(c.get("db"), { tenantId: b.tenantId, action: "PACKAGE_BOOKING_ANONYMISED", entity: "PackageBooking", entityId: b.id, ip: ip(c) });
    return c.json({ ok: true, message: "Your personal data for this booking has been deleted. Financial records without personal details are kept as the law requires." });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsPublicRoutes.post("/privacy/:reference/marketing", zValidator("json", z.object({ t: z.string().min(20).max(100), optIn: z.boolean() })), async (c) => {
  try {
    const body = c.req.valid("json");
    const b = await bookingByToken(c, c.req.param("reference"), body.t);
    await c.get("db").update(packageBookings).set({ marketingOptIn: body.optIn, updatedAt: new Date() }).where(eq(packageBookings.id, b.id));
    return c.json({ ok: true, marketingOptIn: body.optIn });
  } catch (err) { return packageErrorResponse(c, err); }
});

// ════════════════════════════════════════════════════════════════════════════
// Stripe webhook
// ════════════════════════════════════════════════════════════════════════════

stripePackagesWebhook.post("/", async (c) => {
  if (!stripeConfigured(c.env)) return c.json({ error: "Stripe is not configured", code: "STRIPE_NOT_CONFIGURED" }, 503);
  const raw = await c.req.text();
  if (!(await verifyStripeSignature(c.env.STRIPE_WEBHOOK_SECRET!, c.req.header("stripe-signature"), raw))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  let event: { type?: string; data?: { object?: Record<string, any> } };
  try { event = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
  const session = event.data?.object ?? {};
  const sessionId = typeof session.id === "string" ? session.id : "";
  if (!sessionId) return c.json({ ok: true, ignored: true });
  const db = c.get("db");
  const [pay] = await db.select().from(packagePayments).where(and(eq(packagePayments.gateway, STRIPE_GATEWAY), eq(packagePayments.gatewayOrderId, sessionId))).limit(1);
  if (!pay) return c.json({ ok: true, matched: false });

  if ((event.type === "checkout.session.completed" && session.payment_status === "paid") || event.type === "checkout.session.async_payment_succeeded") {
    await applyPackagePayment(c.env, db, pay.id, typeof session.payment_intent === "string" ? session.payment_intent : sessionId);
  } else if ((event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") && pay.status === "PENDING") {
    await db.update(packagePayments).set({ status: "FAILED", updatedAt: new Date() }).where(eq(packagePayments.id, pay.id));
  }
  return c.json({ ok: true });
});

// ════════════════════════════════════════════════════════════════════════════
// Admin
// ════════════════════════════════════════════════════════════════════════════

packageOpsAdminRoutes.get("/docs/:bookingId/:kind", async (c) => {
  try {
    const kind = c.req.param("kind") as DocKind;
    if (!DOC_KINDS.includes(kind)) return c.json({ error: "Unknown document" }, 404);
    return await docResponse(c, await adminBooking(c, c.req.param("bookingId")), kind, true);
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsAdminRoutes.post("/bookings/:id/stripe-link", async (c) => {
  try { return c.json(await stripeLinkFor(c, await adminBooking(c, c.req.param("id")))); }
  catch (err) { return packageErrorResponse(c, err); }
});

async function departureBookings(c: Ctx, departureId: string) {
  const [dep] = await c.get("db").select({ d: packageDepartures, title: tourPackages.title }).from(packageDepartures)
    .innerJoin(tourPackages, eq(tourPackages.id, packageDepartures.packageId))
    .where(and(eq(packageDepartures.id, departureId), eq(tourPackages.tenantId, c.get("tenantId")))).limit(1);
  if (!dep) throw new PackageError("DEPARTURE_NOT_FOUND", "Departure not found", 404);
  const bookings = await c.get("db").select().from(packageBookings)
    .where(and(eq(packageBookings.departureId, departureId), inArray(packageBookings.status, ["CONFIRMED", "COMPLETED"])))
    .orderBy(asc(packageBookings.createdAt));
  return { dep, bookings };
}

function csvResponse(name: string, csv: string) {
  return new Response("﻿" + csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
}

packageOpsAdminRoutes.get("/departures/:departureId/rooming-list.csv", async (c) => {
  try {
    const { dep, bookings } = await departureBookings(c, c.req.param("departureId"));
    const rows: unknown[][] = [["Booking", "Room", "Room type", "Hotel option", "Guests", "Adults", "Children", "Infants", "Lead contact", "Phone", "Special requests"]];
    for (const b of bookings) {
      for (const r of allocateRooms(b.rooms ?? [], b.travellers ?? [])) {
        const room = b.rooms[r.room - 1];
        rows.push([b.reference, r.room, r.roomType, b.hotelTier ?? "", r.occupants.map(travellerName).join("; ") || "TBC",
          room.adults, room.childrenWithBed + room.childrenNoBed, room.infants, b.contactName, b.contactPhone, b.specialRequests ?? ""]);
      }
    }
    return csvResponse(`rooming-list-${dep.d.startDate}.csv`, toCsv(rows));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageOpsAdminRoutes.get("/departures/:departureId/manifest.csv", async (c) => {
  try {
    const { dep, bookings } = await departureBookings(c, c.req.param("departureId"));
    const rows: unknown[][] = [["Booking", "Type", "Title", "First name", "Last name", "Date of birth", "Gender", "Nationality", "Passport", "Passport expiry", "Room", "Room type", "Hotel option", "Lead contact", "Email", "Phone", "Special requests"]];
    for (const b of bookings) {
      const rooms = allocateRooms(b.rooms ?? [], b.travellers ?? []);
      const roomOf = (t: unknown) => rooms.find((r) => r.occupants.includes(t as never));
      if (!b.travellers?.length) rows.push([b.reference, "", "", "", "", "", "", b.nationality ?? "", "", "", "", "", b.hotelTier ?? "", b.contactName, b.contactEmail, b.contactPhone, b.specialRequests ?? ""]);
      for (const t of b.travellers ?? []) {
        const r = roomOf(t);
        rows.push([b.reference, t.type, t.title ?? "", t.firstName, t.lastName, t.dob ?? "", t.gender ?? "", t.nationality ?? b.nationality ?? "",
          t.passportNumber ?? "", t.passportExpiry ?? "", r?.room ?? "", r?.roomType ?? "", b.hotelTier ?? "", b.contactName, b.contactEmail, b.contactPhone, b.specialRequests ?? ""]);
      }
    }
    return csvResponse(`manifest-${dep.d.startDate}.csv`, toCsv(rows));
  } catch (err) { return packageErrorResponse(c, err); }
});

// Waitlist
packageOpsAdminRoutes.get("/waitlist", async (c) => {
  const q = c.req.query();
  const conds = [eq(packageWaitlist.tenantId, c.get("tenantId"))];
  if (q.packageId) conds.push(eq(packageWaitlist.packageId, q.packageId));
  if (q.departureId) conds.push(eq(packageWaitlist.departureId, q.departureId));
  if (q.status) conds.push(eq(packageWaitlist.status, q.status as "WAITING"));
  const rows = await c.get("db").select({ w: packageWaitlist, packageTitle: tourPackages.title, startDate: packageDepartures.startDate })
    .from(packageWaitlist).innerJoin(tourPackages, eq(tourPackages.id, packageWaitlist.packageId))
    .leftJoin(packageDepartures, eq(packageDepartures.id, packageWaitlist.departureId))
    .where(and(...conds)).orderBy(asc(packageWaitlist.createdAt)).limit(500);
  return c.json({ waitlist: rows.map((r) => ({ ...r.w, packageTitle: r.packageTitle, startDate: r.startDate })) });
});

packageOpsAdminRoutes.patch("/waitlist/:id", zValidator("json", z.object({ status: z.enum(["WAITING", "NOTIFIED", "CONVERTED", "CANCELLED"]) })), async (c) => {
  const [row] = await c.get("db").update(packageWaitlist).set({ status: c.req.valid("json").status })
    .where(and(eq(packageWaitlist.id, c.req.param("id")), eq(packageWaitlist.tenantId, c.get("tenantId")))).returning();
  if (!row) return c.json({ error: "Waitlist entry not found" }, 404);
  return c.json({ entry: row });
});

// Promo codes
const promoSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, "Use 2–40 letters, digits, - or _").transform((s) => s.toUpperCase()),
  description: z.string().max(300).nullable().optional(),
  discountType: z.enum(["PERCENT", "FIXED"]),
  value: z.number().positive().max(10_000_000),
  currency: z.enum(CURRENCIES).nullable().optional(),
  minPax: z.number().int().min(1).max(200).default(1),
  minAmount: z.number().min(0).max(100_000_000).default(0),
  packageIds: z.array(z.string().max(64)).max(200).default([]),
  validFrom: dateStr.nullable().optional(), validTo: dateStr.nullable().optional(),
  maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  isActive: z.boolean().default(true),
}).refine((p) => p.discountType !== "PERCENT" || p.value <= 100, { message: "A percentage must be 100 or less", path: ["value"] })
  .refine((p) => p.discountType !== "FIXED" || Boolean(p.currency), { message: "A fixed discount needs a currency", path: ["currency"] })
  .refine((p) => !p.validFrom || !p.validTo || p.validFrom <= p.validTo, { message: "Valid-to must be after valid-from", path: ["validTo"] });

function promoRow(p: z.infer<typeof promoSchema>) {
  return {
    code: p.code, description: p.description ?? null, discountType: p.discountType, value: p.value.toFixed(2),
    currency: p.discountType === "FIXED" ? p.currency ?? null : null, minPax: p.minPax, minAmount: p.minAmount.toFixed(2),
    packageIds: p.packageIds, validFrom: p.validFrom ?? null, validTo: p.validTo ?? null, maxUses: p.maxUses ?? null, isActive: p.isActive,
  };
}

packageOpsAdminRoutes.get("/promo-codes", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(packagePromoCodes).where(eq(packagePromoCodes.tenantId, c.get("tenantId"))).orderBy(desc(packagePromoCodes.createdAt));
  const usage = await db.select({
    code: packageBookings.promoCode, currency: packageBookings.currency,
    bookings: sql<number>`count(*) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED'))::int`,
    discount: sql<number>`coalesce(sum(${packageBookings.discountAmount}) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED')), 0)::float`,
    sales: sql<number>`coalesce(sum(${packageBookings.totalAmount}) FILTER (WHERE ${packageBookings.status} IN ('CONFIRMED','COMPLETED')), 0)::float`,
  }).from(packageBookings).where(and(eq(packageBookings.tenantId, c.get("tenantId")), sql`${packageBookings.promoCode} IS NOT NULL`))
    .groupBy(packageBookings.promoCode, packageBookings.currency);
  return c.json({
    promoCodes: rows.map((p) => ({
      ...p, value: num(p.value), minAmount: num(p.minAmount),
      usage: usage.filter((u) => u.code === p.code).map((u) => ({ currency: u.currency, bookings: u.bookings, discount: round2(u.discount), sales: round2(u.sales) })),
    })),
  });
});

packageOpsAdminRoutes.post("/promo-codes", zValidator("json", promoSchema), async (c) => {
  const body = c.req.valid("json");
  const [row] = await c.get("db").insert(packagePromoCodes).values({ ...promoRow(body), tenantId: c.get("tenantId") }).onConflictDoNothing().returning();
  if (!row) return c.json({ error: `The code ${body.code} already exists`, code: "PROMO_EXISTS" }, 409);
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_PROMO_CREATED", entity: "PackagePromoCode", entityId: row.id, after: promoRow(body), ip: ip(c) });
  return c.json({ promoCode: row }, 201);
});

packageOpsAdminRoutes.patch("/promo-codes/:id", zValidator("json", promoSchema), async (c) => {
  const body = c.req.valid("json");
  try {
    const [row] = await c.get("db").update(packagePromoCodes).set(promoRow(body))
      .where(and(eq(packagePromoCodes.id, c.req.param("id")), eq(packagePromoCodes.tenantId, c.get("tenantId")))).returning();
    if (!row) return c.json({ error: "Promo code not found" }, 404);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_PROMO_UPDATED", entity: "PackagePromoCode", entityId: row.id, after: promoRow(body), ip: ip(c) });
    return c.json({ promoCode: row });
  } catch {
    return c.json({ error: `The code ${body.code} already exists`, code: "PROMO_EXISTS" }, 409);
  }
});

packageOpsAdminRoutes.delete("/promo-codes/:id", async (c) => {
  const [row] = await c.get("db").delete(packagePromoCodes)
    .where(and(eq(packagePromoCodes.id, c.req.param("id")), eq(packagePromoCodes.tenantId, c.get("tenantId")))).returning({ id: packagePromoCodes.id, code: packagePromoCodes.code });
  if (!row) return c.json({ error: "Promo code not found" }, 404);
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_PROMO_DELETED", entity: "PackagePromoCode", entityId: row.id, before: { code: row.code }, ip: ip(c) });
  return c.json({ ok: true });
});

// Affiliates
const affiliateSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, "Use 2–40 letters, digits, - or _").transform((s) => s.toUpperCase()),
  name: z.string().trim().min(2).max(120), email: z.string().trim().email().max(200).nullable().optional(),
  commissionPercent: z.number().min(0).max(50), isActive: z.boolean().default(true),
});

packageOpsAdminRoutes.get("/affiliates", async (c) => {
  const rows = await c.get("db").select().from(packageAffiliates).where(eq(packageAffiliates.tenantId, c.get("tenantId"))).orderBy(asc(packageAffiliates.code));
  return c.json({ affiliates: rows.map((a) => ({ ...a, commissionPercent: num(a.commissionPercent), link: `https://tripcod.com/holidays?ref=${encodeURIComponent(a.code)}` })) });
});

packageOpsAdminRoutes.post("/affiliates", zValidator("json", affiliateSchema), async (c) => {
  const b = c.req.valid("json");
  const [row] = await c.get("db").insert(packageAffiliates).values({
    tenantId: c.get("tenantId"), code: b.code, name: b.name, email: b.email ?? null, commissionPercent: b.commissionPercent.toFixed(2), isActive: b.isActive,
  }).onConflictDoNothing().returning();
  if (!row) return c.json({ error: `The code ${b.code} already exists`, code: "AFFILIATE_EXISTS" }, 409);
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_AFFILIATE_CREATED", entity: "PackageAffiliate", entityId: row.id, after: b, ip: ip(c) });
  return c.json({ affiliate: row }, 201);
});

packageOpsAdminRoutes.patch("/affiliates/:id", zValidator("json", affiliateSchema.partial()), async (c) => {
  const b = c.req.valid("json");
  try {
    const [row] = await c.get("db").update(packageAffiliates).set({
      ...(b.code ? { code: b.code } : {}), ...(b.name ? { name: b.name } : {}), ...(b.email !== undefined ? { email: b.email } : {}),
      ...(b.commissionPercent !== undefined ? { commissionPercent: b.commissionPercent.toFixed(2) } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}),
    }).where(and(eq(packageAffiliates.id, c.req.param("id")), eq(packageAffiliates.tenantId, c.get("tenantId")))).returning();
    if (!row) return c.json({ error: "Affiliate not found" }, 404);
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_AFFILIATE_UPDATED", entity: "PackageAffiliate", entityId: row.id, after: b, ip: ip(c) });
    return c.json({ affiliate: row });
  } catch {
    return c.json({ error: "That code is already used", code: "AFFILIATE_EXISTS" }, 409);
  }
});

function rangeOf(c: Ctx, days = 90) {
  const today = todayIso();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("from") ?? "") ? c.req.query("from")! : new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("to") ?? "") ? c.req.query("to")! : today;
  return { from, to };
}

async function confirmedBookingsInRange(c: Ctx, from: string, to: string, extra: ReturnType<typeof eq>[] = []) {
  return c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")), inArray(packageBookings.status, ["CONFIRMED", "COMPLETED"]),
    sql`coalesce(${packageBookings.confirmedAt}, ${packageBookings.createdAt})::date BETWEEN ${from}::date AND ${to}::date`, ...extra,
  )).limit(10_000);
}

packageOpsAdminRoutes.get("/affiliates/report", async (c) => {
  const { from, to } = rangeOf(c);
  const [affiliates, rows] = await Promise.all([
    c.get("db").select().from(packageAffiliates).where(eq(packageAffiliates.tenantId, c.get("tenantId"))),
    confirmedBookingsInRange(c, from, to, [sql`${packageBookings.affiliateCode} IS NOT NULL` as unknown as ReturnType<typeof eq>]),
  ]);
  const report = affiliates.map((a) => {
    const mine = rows.filter((b) => b.affiliateCode === a.code);
    const byCur = new Map<string, { bookings: number; sales: number; preTax: number }>();
    for (const b of mine) {
      const cur = byCur.get(b.currency) ?? { bookings: 0, sales: 0, preTax: 0 };
      cur.bookings += 1; cur.sales += num(b.totalAmount); cur.preTax += invoiceBreakdown(b.priceLines ?? []).taxable;
      byCur.set(b.currency, cur);
    }
    return {
      id: a.id, code: a.code, name: a.name, commissionPercent: num(a.commissionPercent), isActive: a.isActive,
      totals: [...byCur].map(([currency, v]) => ({ currency, bookings: v.bookings, sales: round2(v.sales), preTaxSales: round2(v.preTax), commission: round2(v.preTax * num(a.commissionPercent) / 100) })),
    };
  });
  return c.json({ range: { from, to }, affiliates: report });
});

// Funnel + margin report
packageOpsAdminRoutes.get("/funnel", async (c) => {
  const { from, to } = rangeOf(c, 30);
  const packageId = c.req.query("packageId");
  const db = c.get("db");
  const evConds = [eq(packageEvents.tenantId, c.get("tenantId")), sql`${packageEvents.createdAt}::date BETWEEN ${from}::date AND ${to}::date`];
  if (packageId) evConds.push(eq(packageEvents.packageId, packageId));
  const [byType, byAffiliate, bookings] = await Promise.all([
    db.select({ type: packageEvents.type, n: sql<number>`count(*)::int`, sessions: sql<number>`count(DISTINCT ${packageEvents.sessionId})::int` })
      .from(packageEvents).where(and(...evConds)).groupBy(packageEvents.type),
    db.select({ code: packageEvents.affiliateCode, type: packageEvents.type, n: sql<number>`count(*)::int` })
      .from(packageEvents).where(and(...evConds, sql`${packageEvents.affiliateCode} IS NOT NULL`)).groupBy(packageEvents.affiliateCode, packageEvents.type),
    confirmedBookingsInRange(c, from, to, packageId ? [eq(packageBookings.packageId, packageId)] : []),
  ]);
  const count = (t: string) => byType.find((x) => x.type === t)?.n ?? 0;
  const pct = (a: number, b: number) => (b > 0 ? round2(a * 100 / b) : null);
  const steps = { views: count("VIEW"), quotes: count("QUOTE"), bookStarts: count("BOOK_START"), booked: count("BOOKED"), enquiries: count("ENQUIRY") };

  type Agg = { key: string; label: string; currency: string; bookings: number; travellers: number; sales: number; tax: number; tcs: number; commission: number; cost: number };
  const agg = (map: Map<string, Agg>, key: string, label: string, b: PackageBookingRow) => {
    const k = `${key}|${b.currency}`;
    const a = map.get(k) ?? { key, label, currency: b.currency, bookings: 0, travellers: 0, sales: 0, tax: 0, tcs: 0, commission: 0, cost: 0 };
    const br = invoiceBreakdown(b.priceLines ?? []);
    a.bookings += 1; a.travellers += b.paxCount; a.sales += num(b.totalAmount); a.tax += br.tax; a.tcs += br.tcs;
    a.commission += num(b.agentCommission); a.cost += num(b.costAmount);
    map.set(k, a);
  };
  const byPkg = new Map<string, Agg>(); const byDep = new Map<string, Agg>();
  for (const b of bookings) {
    agg(byPkg, b.packageId, b.packageTitle, b);
    if (b.departureId) agg(byDep, b.departureId, `${b.packageTitle} · ${b.travelDate}`, b);
  }
  const margin = (a: Agg) => {
    const net = a.sales - a.tax - a.tcs - a.commission;
    return { ...a, sales: round2(a.sales), tax: round2(a.tax), tcs: round2(a.tcs), commission: round2(a.commission), cost: round2(a.cost),
      margin: a.cost > 0 ? round2(net - a.cost) : null, marginPercent: a.cost > 0 && net > 0 ? round2((net - a.cost) * 100 / net) : null };
  };
  const affCodes = [...new Set(byAffiliate.map((x) => x.code!))];
  return c.json({
    range: { from, to }, packageId: packageId ?? null,
    steps,
    conversion: {
      viewToQuote: pct(steps.quotes, steps.views), quoteToStart: pct(steps.bookStarts, steps.quotes),
      startToBooked: pct(steps.booked, steps.bookStarts), viewToBooked: pct(steps.booked, steps.views),
    },
    uniqueSessions: Object.fromEntries(byType.map((x) => [x.type, x.sessions])),
    byAffiliate: affCodes.map((code) => {
      const n = (t: string) => byAffiliate.find((x) => x.code === code && x.type === t)?.n ?? 0;
      return { code, views: n("VIEW"), quotes: n("QUOTE"), bookStarts: n("BOOK_START"), booked: n("BOOKED"), conversion: pct(n("BOOKED"), n("VIEW")) };
    }),
    margin: { byPackage: [...byPkg.values()].map(margin), byDeparture: [...byDep.values()].map(margin) },
    note: "Margin is shown only where a supplier cost is set on the package (Pricing tab → supplier costs).",
  });
});

// Settings
const settingsSchema = z.object({
  cashbackPercent: z.number().min(0).max(20), opsEmail: z.union([z.string().trim().email().max(200), z.literal("")]),
  whatsappEnabled: z.boolean(), gstin: z.string().trim().max(20), trn: z.string().trim().max(20),
  companyName: z.string().trim().max(120), companyAddress: z.string().trim().max(300),
  supportPhone: z.string().trim().max(30), emergencyPhone: z.string().trim().max(30),
});
packageOpsAdminRoutes.get("/settings", async (c) => c.json({ settings: await getPackageOpsSettings(c.env, c.get("tenantId")), defaults: DEFAULT_PACKAGE_OPS_SETTINGS }));
packageOpsAdminRoutes.put("/settings", zValidator("json", settingsSchema), async (c) => {
  const before = await getPackageOpsSettings(c.env, c.get("tenantId"));
  const next = { ...before, ...c.req.valid("json") };
  await savePackageOpsSettings(c.env, c.get("tenantId"), next);
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_SETTINGS_UPDATED", entity: "PackageSettings", before, after: next, ip: ip(c) });
  return c.json({ settings: next });
});

// TripSafe travel insurance as a package add-on (TripSafe is quoted live per trip, so prices are set here).
packageOpsAdminRoutes.post("/packages/:id/insurance-addon", zValidator("json", z.object({
  prices: z.record(z.enum(CURRENCIES), z.number().min(0).max(1_000_000)).refine((p) => Object.keys(p).length > 0, "Give at least one price"),
  description: z.string().max(500).optional(),
})), async (c) => {
  const db = c.get("db");
  const [pkg] = await db.select({ id: tourPackages.id }).from(tourPackages).where(and(eq(tourPackages.id, c.req.param("id")), eq(tourPackages.tenantId, c.get("tenantId")))).limit(1);
  if (!pkg) return c.json({ error: "Package not found" }, 404);
  const body = c.req.valid("json");
  const name = "Travel insurance (TripSafe)";
  const description = body.description ?? "Medical, trip cancellation, baggage and delay cover for the whole trip. Policy issued by our insurance partner after booking.";
  const [existing] = await db.select({ id: packageAddons.id }).from(packageAddons).where(and(eq(packageAddons.packageId, pkg.id), eq(packageAddons.name, name))).limit(1);
  const [row] = existing
    ? await db.update(packageAddons).set({ prices: body.prices, description, pricing: "PER_PERSON", isActive: true }).where(eq(packageAddons.id, existing.id)).returning()
    : await db.insert(packageAddons).values({ packageId: pkg.id, name, description, pricing: "PER_PERSON", prices: body.prices, isActive: true, sortOrder: 0 }).returning();
  await audit(db, { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "PACKAGE_INSURANCE_ADDON", entity: "TourPackage", entityId: pkg.id, after: body.prices, ip: ip(c) });
  return c.json({ addon: row }, existing ? 200 : 201);
});
