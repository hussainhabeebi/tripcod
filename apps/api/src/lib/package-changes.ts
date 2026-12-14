// Holiday package bookings: date changes, customer cancellation, delete.
//
// Who may do what
//   Customer (booking page link, or signed in)
//     • cancel a HELD or CONFIRMED booking before the trip starts. The refund
//       follows the package's cancellation policy (refundFor) and is shown
//       before they confirm; the team pays it and marks it complete as today.
//     • ask to move a CONFIRMED booking to another date. The team approves
//       (hotels and flights must be re-checked, the price may differ) or declines.
//     • remove a CANCELLED / EXPIRED / COMPLETED booking from My Trips (hidden only).
//   Admin
//     • change the date of a HELD or CONFIRMED booking directly, optionally with
//       a price difference, and approve or decline customer requests.
//     • cancel (existing route) and delete CANCELLED / EXPIRED bookings that owe
//       no refund.
//
// Fixed-departure packages move to another departure of the same package: the
// seats are taken on the new departure in one conditional UPDATE (so it can't
// oversell) before they are released on the old one. Flexible packages keep
// the trip length and move to any date the package allows.

import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@tripcod/db";
import { packageBookings, packageDepartures, tourPackages, type PackageQuoteLine } from "@tripcod/db/schema";
import type { Env } from "../types.js";
import { emailLayout, sendMail } from "./email.js";
import {
  PackageError, addDays, cancelPackageBooking, customerBookingUrl, daysUntil, dispatchPartnerEvent, refundFor, round2,
  type PackageBookingRow,
} from "./packages.js";

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const LIVE = ["HELD", "CONFIRMED"] as const;
const isLive = (s: string) => (LIVE as readonly string[]).includes(s);

type B = Pick<PackageBookingRow, "status" | "travelDate" | "paymentStatus" | "dateChangeRequest" | "customerHiddenAt">;

// What a customer may do now (shown on the booking page so only working buttons appear).
export function customerPackageActions(b: B, policy: Parameters<typeof refundFor>[1] = [], full?: PackageBookingRow) {
  const notStarted = daysUntil(b.travelDate) > 0;
  const canCancel = isLive(b.status) && notStarted;
  return {
    canCancel,
    cancellation: canCancel && full ? refundFor(full, policy) : null,
    canRequestDateChange: b.status === "CONFIRMED" && notStarted && !b.dateChangeRequest,
    dateChangeRequest: b.dateChangeRequest ?? null,
    canRemove: !b.customerHiddenAt && ["CANCELLED", "EXPIRED", "COMPLETED"].includes(b.status),
  };
}

export function adminPackageActions(b: B) {
  return {
    canChangeDate: isLive(b.status) && daysUntil(b.travelDate) > 0,
    canReviewDateChange: !!b.dateChangeRequest && isLive(b.status),
    canDelete: (b.status === "CANCELLED" || b.status === "EXPIRED") && b.paymentStatus !== "REFUND_PENDING",
  };
}

export interface DateTarget { departureId?: string | null; travelDate?: string | null }

// Works out the new travel / return dates and departure, checking the package's rules.
export async function resolveNewDates(db: Db, b: PackageBookingRow, target: DateTarget, opts: { customer: boolean }) {
  const [pkg] = await db.select({ type: tourPackages.type, minAdvanceDays: tourPackages.minAdvanceDays })
    .from(tourPackages).where(eq(tourPackages.id, b.packageId)).limit(1);
  if (!pkg) throw new PackageError("PACKAGE_NOT_FOUND", "The package of this booking no longer exists", 404);

  if (b.departureId || pkg.type === "FIXED_DEPARTURE") {
    if (!target.departureId) throw new PackageError("DEPARTURE_REQUIRED", "Choose a new departure date", 400);
    if (target.departureId === b.departureId) throw new PackageError("SAME_DATE", "Choose a date different from the current one", 400);
    const [dep] = await db.select().from(packageDepartures)
      .where(and(eq(packageDepartures.id, target.departureId), eq(packageDepartures.packageId, b.packageId))).limit(1);
    if (!dep) throw new PackageError("DEPARTURE_NOT_FOUND", "That departure is not available for this package", 404);
    if (dep.status !== "OPEN") throw new PackageError("DEPARTURE_CLOSED", "That departure is no longer open", 409);
    if (daysUntil(dep.startDate) < 1) throw new PackageError("TRAVEL_DATE_PAST", "Choose a departure in the future", 400);
    if (dep.seatsTotal - dep.seatsSold - dep.seatsHeld < b.paxCount) {
      throw new PackageError("DEPARTURE_SOLD_OUT", "Not enough seats left on that departure", 409);
    }
    return { travelDate: dep.startDate, returnDate: dep.endDate, departureId: dep.id as string | null };
  }

  const d = target.travelDate ?? "";
  if (!ISO.test(d) || addDays(d, 0) !== d) throw new PackageError("TRAVEL_DATE_REQUIRED", "Choose a valid travel date", 400);
  if (d === b.travelDate) throw new PackageError("SAME_DATE", "Choose a date different from the current one", 400);
  const minDays = opts.customer ? Math.max(pkg.minAdvanceDays, 1) : 1;
  if (daysUntil(d) < minDays) throw new PackageError("TRAVEL_DATE_TOO_SOON", minDays > 1 ? `Choose a date at least ${minDays} days from today` : "Choose a date in the future", 400);
  if (daysUntil(d) > 540) throw new PackageError("TRAVEL_DATE_TOO_FAR", "Travel date is too far ahead", 400);
  const length = Math.round((Date.parse(`${b.returnDate}T00:00:00Z`) - Date.parse(`${b.travelDate}T00:00:00Z`)) / 86_400_000);
  return { travelDate: d, returnDate: addDays(d, Math.max(length, 0)), departureId: null as string | null };
}

const paymentStatusFor = (paid: number, payable: number, current: PackageBookingRow["paymentStatus"]) =>
  current === "REFUND_PENDING" || current === "REFUNDED" ? current : paid <= 0 ? "UNPAID" : paid + 0.005 >= payable ? "PAID" : "PARTIALLY_PAID";

// Admin: move the booking (directly, or approving the customer's request).
export async function changePackageDate(env: Env, db: Db, b: PackageBookingRow, target: DateTarget, opts: { priceDifference?: number; note?: string | null; approvedRequest?: boolean } = {}) {
  if (!adminPackageActions(b).canChangeDate) throw new PackageError("DATE_NOT_CHANGEABLE", `The date of a ${b.status.toLowerCase()} booking can't be changed`, 409);
  const next = await resolveNewDates(db, b, target, { customer: false });

  const diff = round2(opts.priceDifference ?? 0);
  const total = round2(num(b.totalAmount) + diff);
  const payable = round2(total - num(b.agentCommission));
  if (total <= 0) throw new PackageError("PRICE_INVALID", "The price difference would make the total zero or less", 400);
  if (payable + 0.005 < num(b.paidAmount)) {
    throw new PackageError("PRICE_BELOW_PAID", "The new total is less than what the customer has paid. Lower the price by at most the unpaid amount, and refund the rest separately.", 400);
  }

  // Take the seats on the new departure first (conditional, can't oversell).
  const seats = b.seatsHeld;
  const col = b.status === "HELD" ? packageDepartures.seatsHeld : packageDepartures.seatsSold;
  if (next.departureId && seats > 0) {
    const taken = await db.update(packageDepartures).set(b.status === "HELD" ? { seatsHeld: sql`${col} + ${seats}` } : { seatsSold: sql`${col} + ${seats}` })
      .where(and(eq(packageDepartures.id, next.departureId), eq(packageDepartures.status, "OPEN"),
        sql`${packageDepartures.seatsTotal} - ${packageDepartures.seatsSold} - ${packageDepartures.seatsHeld} >= ${seats}`))
      .returning({ id: packageDepartures.id });
    if (!taken.length) throw new PackageError("DEPARTURE_SOLD_OUT", "Those seats were just taken. Choose another date.", 409);
  }

  const lines: PackageQuoteLine[] = diff ? [...(b.priceLines ?? []), { label: `Date change ${b.travelDate} → ${next.travelDate}`, quantity: 1, unitPrice: diff, amount: diff, kind: "ADJUSTMENT" }] : b.priceLines;
  const log = `${new Date().toISOString().slice(0, 16).replace("T", " ")} Date changed ${b.travelDate} → ${next.travelDate}${opts.approvedRequest ? " (customer request)" : ""}${diff ? `, price ${diff > 0 ? "+" : ""}${diff} ${b.currency}` : ""}${opts.note ? `: ${opts.note}` : ""}`;
  const [row] = await db.update(packageBookings).set({
    travelDate: next.travelDate, returnDate: next.returnDate, departureId: next.departureId ?? b.departureId,
    ...(diff ? { totalAmount: total.toFixed(2), priceLines: lines, paymentStatus: paymentStatusFor(num(b.paidAmount), payable, b.paymentStatus) } : {}),
    dateChangeRequest: null, tripReminderSentAt: null,
    internalNotes: [b.internalNotes, log].filter(Boolean).join("\n").slice(-5000),
    updatedAt: new Date(),
  }).where(and(eq(packageBookings.id, b.id), eq(packageBookings.status, b.status), eq(packageBookings.travelDate, b.travelDate))).returning();

  if (!row) {
    if (next.departureId && seats > 0) {
      await db.update(packageDepartures).set(b.status === "HELD" ? { seatsHeld: sql`GREATEST(0, ${col} - ${seats})` } : { seatsSold: sql`GREATEST(0, ${col} - ${seats})` })
        .where(eq(packageDepartures.id, next.departureId));
    }
    throw new PackageError("BOOKING_CHANGED", "This booking changed meanwhile. Reload and try again.", 409);
  }
  // Release the seats on the old departure.
  if (next.departureId && b.departureId && seats > 0) {
    await db.update(packageDepartures).set(b.status === "HELD" ? { seatsHeld: sql`GREATEST(0, ${col} - ${seats})` } : { seatsSold: sql`GREATEST(0, ${col} - ${seats})` })
      .where(eq(packageDepartures.id, b.departureId));
  }
  await Promise.allSettled([
    emailDateChange(env, db, row, "CHANGED", { note: opts.note, previous: b.travelDate, diff }),
    dispatchPartnerEvent(env, db, row, "package.booking.date_changed", { previousTravelDate: b.travelDate, priceDifference: diff }),
  ]);
  return row;
}

// Customer: ask the team to move a confirmed booking.
export async function requestPackageDateChange(env: Env, db: Db, b: PackageBookingRow, target: DateTarget, reason?: string | null) {
  if (b.dateChangeRequest) throw new PackageError("DATE_CHANGE_PENDING", "You already asked for a date change. Our team will be in touch.", 409);
  if (!customerPackageActions(b).canRequestDateChange) {
    throw new PackageError("DATE_NOT_CHANGEABLE", b.status === "HELD" ? "Complete payment first, or cancel and book the date you want." : "The date of this booking can't be changed online. Contact us for help.", 409);
  }
  const next = await resolveNewDates(db, b, target, { customer: true });
  const request = { travelDate: next.travelDate, departureId: next.departureId, reason: reason?.trim().slice(0, 500) || null, requestedAt: new Date().toISOString() };
  const [row] = await db.update(packageBookings).set({ dateChangeRequest: request, updatedAt: new Date() })
    .where(and(eq(packageBookings.id, b.id), eq(packageBookings.status, "CONFIRMED"), sql`${packageBookings.dateChangeRequest} IS NULL`)).returning();
  if (!row) throw new PackageError("BOOKING_CHANGED", "This booking changed meanwhile. Reload and try again.", 409);
  await emailDateChange(env, db, row, "REQUESTED").catch(() => {});
  return row;
}

export async function approvePackageDateChange(env: Env, db: Db, b: PackageBookingRow, opts: { priceDifference?: number; note?: string | null } = {}) {
  const req = b.dateChangeRequest;
  if (!req) throw new PackageError("NO_DATE_CHANGE", "There is no pending date change on this booking", 409);
  return changePackageDate(env, db, b, { departureId: req.departureId, travelDate: req.travelDate }, { ...opts, approvedRequest: true });
}

export async function declinePackageDateChange(env: Env, db: Db, b: PackageBookingRow, note?: string | null) {
  const req = b.dateChangeRequest;
  if (!req) throw new PackageError("NO_DATE_CHANGE", "There is no pending date change on this booking", 409);
  const log = `${new Date().toISOString().slice(0, 16).replace("T", " ")} Date change to ${req.travelDate} declined${note ? `: ${note}` : ""}`;
  const [row] = await db.update(packageBookings).set({
    dateChangeRequest: null, internalNotes: [b.internalNotes, log].filter(Boolean).join("\n").slice(-5000), updatedAt: new Date(),
  }).where(and(eq(packageBookings.id, b.id), sql`${packageBookings.dateChangeRequest} IS NOT NULL`)).returning();
  if (!row) throw new PackageError("BOOKING_CHANGED", "This booking changed meanwhile. Reload and try again.", 409);
  await emailDateChange(env, db, row, "DECLINED", { note, requested: req.travelDate }).catch(() => {});
  return row;
}

// Customer: cancel under the package's cancellation policy.
export async function customerCancelPackage(env: Env, db: Db, b: PackageBookingRow, reason?: string | null) {
  if (!customerPackageActions(b).canCancel) throw new PackageError("NOT_CANCELLABLE", "This booking can't be cancelled online. Contact us for help.", 409);
  // Refund = policy amount (no override from the customer).
  const r = await cancelPackageBooking(env, db, b, { reason: `Cancelled by customer${reason?.trim() ? `: ${reason.trim()}` : ""}` });
  if (b.dateChangeRequest) await db.update(packageBookings).set({ dateChangeRequest: null }).where(eq(packageBookings.id, b.id));
  return r;
}

export async function hideFromCustomer(db: Db, b: PackageBookingRow) {
  if (!customerPackageActions(b).canRemove) throw new PackageError("NOT_REMOVABLE", "Only cancelled, expired or completed bookings can be removed", 409);
  await db.update(packageBookings).set({ customerHiddenAt: new Date() }).where(and(eq(packageBookings.id, b.id), inArray(packageBookings.status, ["CANCELLED", "EXPIRED", "COMPLETED"])));
}

export async function deletePackageBooking(db: Db, b: PackageBookingRow) {
  if (!adminPackageActions(b).canDelete) {
    throw new PackageError("NOT_DELETABLE", b.paymentStatus === "REFUND_PENDING" ? "Complete the pending refund before deleting this booking" : "Cancel this booking before deleting it", 409);
  }
  const gone = await db.delete(packageBookings)
    .where(and(eq(packageBookings.id, b.id), inArray(packageBookings.status, ["CANCELLED", "EXPIRED"]), sql`${packageBookings.paymentStatus} <> 'REFUND_PENDING'`))
    .returning({ id: packageBookings.id });
  if (!gone.length) throw new PackageError("BOOKING_CHANGED", "This booking changed meanwhile. Reload and try again.", 409);
}

// ── Emails ───────────────────────────────────────────────────────────────────

const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
const fmt = (n: number, cur: string) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur }).format(n); } catch { return `${cur} ${n.toFixed(2)}`; } };

async function emailDateChange(env: Env, db: Db, b: PackageBookingRow, kind: "REQUESTED" | "CHANGED" | "DECLINED", extra: { note?: string | null; previous?: string; diff?: number; requested?: string } = {}) {
  const req = b.dateChangeRequest;
  const copy = {
    REQUESTED: { subject: `Date change requested: ${b.reference}`, title: "We have your date change request", text: "Our team will re-check hotels and flights for the new date and confirm any difference in price before moving your booking.", ops: true },
    CHANGED:   { subject: `New travel dates: ${b.reference}`, title: "Your travel dates have changed", text: "Your holiday has been moved to the new dates below.", ops: false },
    DECLINED:  { subject: `Date change not possible: ${b.reference}`, title: "We couldn't change your dates", text: "We were unable to move your holiday to the date you asked for. Your booking stays on its current dates.", ops: false },
  }[kind];
  const rows: [string, string][] = [["Booking reference", b.reference], ["Package", b.packageTitle], ["Travel dates", `${longDate(b.travelDate)} – ${longDate(b.returnDate)}`]];
  if (kind === "REQUESTED" && req) rows.push(["Requested date", longDate(req.travelDate)]);
  if (kind === "CHANGED" && extra.previous) rows.push(["Previous date", longDate(extra.previous)]);
  if (kind === "DECLINED" && extra.requested) rows.push(["Requested date", longDate(extra.requested)]);
  if (kind === "CHANGED" && extra.diff) rows.push([extra.diff > 0 ? "Additional amount" : "Price reduced by", fmt(Math.abs(extra.diff), b.currency)]);
  await sendMail(env, db, b.tenantId, {
    to: b.contactEmail, category: "booking", copyOps: copy.ops,
    idempotencyKey: `pkg-date:${b.id}:${kind}:${b.updatedAt instanceof Date ? b.updatedAt.getTime() : String(b.updatedAt)}`,
    subject: copy.subject,
    html: emailLayout({
      title: copy.title,
      body: `<p>Hi ${esc(b.contactName)},</p><p>${esc(copy.text)}</p>${extra.note ? `<p><strong>Note from our team:</strong> ${esc(extra.note)}</p>` : ""}`,
      rows, cta: { label: "View your booking", href: customerBookingUrl(b) },
    }),
  });
}
