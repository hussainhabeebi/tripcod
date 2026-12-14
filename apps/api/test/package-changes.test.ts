import test from "node:test";
import assert from "node:assert/strict";
import { adminPackageActions, customerPackageActions } from "../src/lib/package-changes.js";
import { addDays } from "../src/lib/packages.js";

const today = new Date().toISOString().slice(0, 10);
const b = (status: string, extra: Record<string, unknown> = {}) => ({
  status, travelDate: addDays(today, 30), paymentStatus: "PAID", dateChangeRequest: null, customerHiddenAt: null, ...extra,
}) as any;

test("customer: cancel live bookings before travel; date change only once confirmed", () => {
  const held = customerPackageActions(b("HELD", { paymentStatus: "UNPAID" }));
  assert.equal(held.canCancel, true);
  assert.equal(held.canRequestDateChange, false);     // unpaid: cancel and book the new date instead
  const conf = customerPackageActions(b("CONFIRMED"));
  assert.equal(conf.canCancel, true);
  assert.equal(conf.canRequestDateChange, true);
  assert.equal(conf.canRemove, false);
});

test("customer: one date change request at a time; nothing once the trip has started", () => {
  const pending = customerPackageActions(b("CONFIRMED", { dateChangeRequest: { travelDate: addDays(today, 60), departureId: null, reason: null, requestedAt: "" } }));
  assert.equal(pending.canRequestDateChange, false);
  assert.equal(pending.canCancel, true);
  const started = customerPackageActions(b("CONFIRMED", { travelDate: today }));
  assert.equal(started.canCancel || started.canRequestDateChange, false);
});

test("customer: remove only finished or cancelled bookings, once", () => {
  for (const s of ["CANCELLED", "EXPIRED", "COMPLETED"]) assert.equal(customerPackageActions(b(s)).canRemove, true, s);
  for (const s of ["HELD", "CONFIRMED"]) assert.equal(customerPackageActions(b(s)).canRemove, false, s);
  assert.equal(customerPackageActions(b("CANCELLED", { customerHiddenAt: new Date() })).canRemove, false);
});

test("customer: refund preview follows the cancellation policy", () => {
  const full = { ...b("CONFIRMED"), paidAmount: "1000.00" };
  const a = customerPackageActions(full, [{ daysBefore: 21, refundPercent: 75 }, { daysBefore: 7, refundPercent: 25 }], full);
  assert.deepEqual(a.cancellation, { refundPercent: 75, refundAmount: 750 });
});

test("admin: change dates of live future bookings; delete only closed bookings without a pending refund", () => {
  assert.equal(adminPackageActions(b("HELD")).canChangeDate, true);
  assert.equal(adminPackageActions(b("CONFIRMED")).canChangeDate, true);
  assert.equal(adminPackageActions(b("CONFIRMED", { travelDate: today })).canChangeDate, false);
  assert.equal(adminPackageActions(b("CANCELLED")).canChangeDate, false);
  assert.equal(adminPackageActions(b("CONFIRMED")).canDelete, false);
  assert.equal(adminPackageActions(b("COMPLETED")).canDelete, false);
  assert.equal(adminPackageActions(b("EXPIRED", { paymentStatus: "UNPAID" })).canDelete, true);
  assert.equal(adminPackageActions(b("CANCELLED", { paymentStatus: "REFUNDED" })).canDelete, true);
  assert.equal(adminPackageActions(b("CANCELLED", { paymentStatus: "REFUND_PENDING" })).canDelete, false);
  assert.equal(adminPackageActions(b("CONFIRMED", { dateChangeRequest: { travelDate: "x" } })).canReviewDateChange, true);
  assert.equal(adminPackageActions(b("CANCELLED", { dateChangeRequest: { travelDate: "x" } })).canReviewDateChange, false);
});
