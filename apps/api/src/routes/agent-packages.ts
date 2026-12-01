// Agency portal: tour packages at net price (selling price minus the package's
// agent commission). Agencies pay from their wallet or send the customer a
// payment link.
//
//   GET  /api/agent/packages
//   GET  /api/agent/packages/bookings
//   GET  /api/agent/packages/bookings/:reference
//   POST /api/agent/packages/bookings/:reference/pay   { payWith: WALLET | LINK }
//   POST /api/agent/packages/enquiries
//   GET  /api/agent/packages/:slug
//   POST /api/agent/packages/:slug/quote
//   POST /api/agent/packages/:slug/book                { …, payWith: WALLET | LINK }

import { Hono } from "hono";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { packageBookings, packageEnquiries, packagePayments, tourPackages } from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import {
  PackageError, applyPackagePayment, bookingView, quoteFor, cancelPackageBooking, createPackageBooking,
  createPackagePaymentLink, detailView, loadPackage, nextPaymentDue, searchPackages, round2, type PackageBookingRow,
} from "../lib/packages.js";
import { AgentBlocked, agentWallet, assertAgentCanBook, debitAgentWallet } from "../lib/agent-program.js";
import { background, contactSchema, currencyOf, enquirySchema, packageErrorResponse, quoteSchema, searchQuery, travellerSchema } from "./packages.js";
import { aiHooks } from "../lib/package-ai-hooks.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const AGENT_ROLES = ["AGENT_ADMIN", "AGENT_STAFF", "AGENT_ACCOUNTANT"];

export const agentPackageRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
agentPackageRoutes.use("*", async (c, next) => {
  if (!c.get("agentId") || !AGENT_ROLES.includes(c.get("userRole") ?? "")) throw new HTTPException(403, { message: "Sign in with an agency account" });
  return next();
});

function agentError(c: Ctx, err: unknown) {
  if (err instanceof AgentBlocked) return c.json({ error: err.message, code: (err as { code?: string }).code ?? "AGENT_BLOCKED" }, 403);
  return packageErrorResponse(c, err);
}

async function ownedBooking(c: Ctx, reference: string) {
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.agentId, c.get("agentId")!), eq(packageBookings.reference, reference.toUpperCase()),
  )).limit(1);
  if (!b) throw new PackageError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return b;
}

// Pays what is due now from the agency wallet (atomic debit within balance + credit).
async function payFromWallet(c: Ctx, b: PackageBookingRow) {
  const due = nextPaymentDue(b);
  if (!due) throw new PackageError("NOTHING_DUE", "Nothing is due on this booking", 409);
  const db = c.get("db");
  const wallet = await agentWallet(db, c.get("tenantId"), c.get("agentId")!);
  if (!wallet) throw new PackageError("WALLET_MISSING", "Your agency has no wallet yet. Pay by link or contact support.", 422);
  if (wallet.currency !== b.currency) throw new PackageError("WALLET_CURRENCY", `Your wallet is in ${wallet.currency}. Book this package in ${wallet.currency} to pay from the wallet.`, 422);
  const [pay] = await db.insert(packagePayments).values({
    packageBookingId: b.id, gateway: "AGENT_WALLET", kind: due.kind, amount: due.amount.toFixed(2), currency: b.currency,
    status: "PENDING", performedById: c.get("userId") ?? null, note: "Agency wallet",
  }).returning({ id: packagePayments.id });
  const after = await debitAgentWallet(db, wallet.id, due.amount, { paymentId: `pkg:${pay.id}`, note: `Holiday ${b.reference} (${due.kind.toLowerCase()})`, performedById: c.get("userId") ?? undefined });
  if (after === null) {
    await db.update(packagePayments).set({ status: "FAILED", note: "Insufficient wallet balance", updatedAt: new Date() }).where(eq(packagePayments.id, pay.id));
    throw new PackageError("WALLET_INSUFFICIENT", "Not enough wallet balance or credit. Top up or pay by link.", 422);
  }
  const result = await applyPackagePayment(c.env, db, pay.id, `wallet:${wallet.id}`);
  return { paid: round2(due.amount), kind: due.kind, walletBalance: after, booking: result.applied ? result.booking : b };
}

agentPackageRoutes.get("/", async (c) => {
  const result = await searchPackages(c.get("db"), c.get("tenantId"), "B2B", searchQuery(c));
  const ids = result.items.map((i) => i.id);
  const rates = ids.length ? await c.get("db").select({ id: tourPackages.id, pct: tourPackages.agentCommissionPercent }).from(tourPackages).where(inArray(tourPackages.id, ids)) : [];
  const pct = new Map(rates.map((r) => [r.id, Number(r.pct)]));
  return c.json({
    ...result,
    items: result.items.map((i) => ({
      ...i, agentCommissionPercent: pct.get(i.id) ?? 0,
      netFromPrice: i.fromPrice == null ? null : round2(i.fromPrice * (1 - (pct.get(i.id) ?? 0) / 100)),
    })),
  });
});

agentPackageRoutes.get("/bookings", async (c) => {
  const rows = await c.get("db").select().from(packageBookings)
    .where(and(eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.agentId, c.get("agentId")!)))
    .orderBy(desc(packageBookings.createdAt)).limit(200);
  return c.json({ bookings: rows.map((b) => bookingView(b)) });
});

agentPackageRoutes.get("/bookings/:reference", async (c) => {
  try {
    const b = await ownedBooking(c, c.req.param("reference"));
    return c.json({ booking: bookingView(b, { includeTravellers: true }) });
  } catch (err) { return agentError(c, err); }
});

agentPackageRoutes.post("/bookings/:reference/pay", zValidator("json", z.object({ payWith: z.enum(["WALLET", "LINK"]) })), async (c) => {
  try {
    const b = await ownedBooking(c, c.req.param("reference"));
    if (c.req.valid("json").payWith === "WALLET") {
      const r = await payFromWallet(c, b);
      return c.json({ booking: bookingView(r.booking), walletPayment: { paid: r.paid, kind: r.kind, walletBalance: r.walletBalance } });
    }
    return c.json({ booking: bookingView(b), payment: await createPackagePaymentLink(c.env, c.get("db"), b) });
  } catch (err) { return agentError(c, err); }
});

agentPackageRoutes.post("/enquiries", zValidator("json", enquirySchema.extend({ packageId: z.string().max(64).optional() })), async (c) => {
  const { turnstileToken: _t, ...body } = c.req.valid("json");
  const [row] = await c.get("db").insert(packageEnquiries).values({
    ...body, packageId: body.packageId ?? null, tenantId: c.get("tenantId"), source: "PORTAL", notes: `Agency ${c.get("agentId")}`,
  }).returning({ id: packageEnquiries.id });
  background(c, aiHooks.onEnquiryCreated(c.env, c.get("db"), row.id));
  return c.json({ ok: true, enquiryId: row.id }, 201);
});

agentPackageRoutes.get("/:slug", async (c) => {
  try {
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2B");
    return c.json(detailView(loaded, { currency: currencyOf(c, c.req.query("currency")), lang: c.req.query("lang"), audience: "B2B" }));
  } catch (err) { return agentError(c, err); }
});

agentPackageRoutes.post("/:slug/quote", zValidator("json", quoteSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const loaded = await loadPackage(c.get("db"), c.get("tenantId"), c.req.param("slug"), "B2B");
    return c.json(await quoteFor(c.get("db"), c.get("tenantId"), loaded, { ...body, currency: currencyOf(c, body.currency) }, { agentCommission: true }));
  } catch (err) { return agentError(c, err); }
});

agentPackageRoutes.post("/:slug/book", zValidator("json", quoteSchema.extend({
  contact: contactSchema,
  travellers: z.array(travellerSchema).max(40).optional(),
  specialRequests: z.string().max(1000).optional(),
  payWith: z.enum(["WALLET", "LINK"]).default("WALLET"),
})), async (c) => {
  try {
    const body = c.req.valid("json");
    const db = c.get("db");
    await assertAgentCanBook(c.env, db, c.get("tenantId"), c.get("agentId")!);
    const loaded = await loadPackage(db, c.get("tenantId"), c.req.param("slug"), "B2B");
    const { booking } = await createPackageBooking(db, {
      tenantId: c.get("tenantId"), loaded, channel: "B2B_PORTAL",
      quoteInput: { ...body, currency: currencyOf(c, body.currency) },
      contact: body.contact, travellers: body.travellers, specialRequests: body.specialRequests,
      agentId: c.get("agentId")!, userId: c.get("userId") ?? null, consent: true,
    });
    if (body.payWith === "WALLET") {
      try {
        const r = await payFromWallet(c, booking);
        return c.json({ booking: bookingView(r.booking), walletPayment: { paid: r.paid, kind: r.kind, walletBalance: r.walletBalance } }, 201);
      } catch (err) {
        // Wallet could not pay: release the seats straight away.
        await cancelPackageBooking(c.env, db, booking, { reason: "Agency wallet payment failed", refundAmount: 0 }).catch(() => {});
        throw err;
      }
    }
    return c.json({ booking: bookingView(booking), payment: await createPackagePaymentLink(c.env, db, booking) }, 201);
  } catch (err) { return agentError(c, err); }
});
