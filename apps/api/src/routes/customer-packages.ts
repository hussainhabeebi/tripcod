// Signed-in customer's holiday package bookings (mounted at /api/profile/package-bookings)
//
//   GET    /      bookings linked to the account (removed ones hidden), each with its booking page link
//   DELETE /:id   remove a cancelled / expired / completed booking from the list (staff still see it)
//
// Cancel and date change happen on the booking page (/holidays/booking/:reference),
// which works for guests too.

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, desc, eq, isNull } from "drizzle-orm";
import { packageBookings } from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import { bookingView, customerBookingUrl } from "../lib/packages.js";
import { customerPackageActions, hideFromCustomer } from "../lib/package-changes.js";
import { packageErrorResponse } from "./packages.js";

export const customerPackageRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

function requireCustomer(c: any) {
  if (c.get("userRole") !== "CUSTOMER" || !c.get("userId")) throw new HTTPException(403, { message: "Sign in with a customer account" });
  return c.get("userId") as string;
}

customerPackageRoutes.get("/", async (c) => {
  const userId = requireCustomer(c);
  const rows = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.tenantId, c.get("tenantId")), eq(packageBookings.userId, userId), isNull(packageBookings.customerHiddenAt),
  )).orderBy(desc(packageBookings.createdAt)).limit(100);
  return c.json({ bookings: rows.map((b) => ({ ...bookingView(b), url: customerBookingUrl(b), actions: customerPackageActions(b) })) });
});

customerPackageRoutes.delete("/:id", async (c) => {
  const userId = requireCustomer(c);
  const [b] = await c.get("db").select().from(packageBookings).where(and(
    eq(packageBookings.id, c.req.param("id")), eq(packageBookings.tenantId, c.get("tenantId")),
    eq(packageBookings.userId, userId), isNull(packageBookings.customerHiddenAt),
  )).limit(1);
  if (!b) throw new HTTPException(404, { message: "Booking not found" });
  try {
    await hideFromCustomer(c.get("db"), b);
    return c.json({ ok: true });
  } catch (err) { return packageErrorResponse(c, err); }
});
