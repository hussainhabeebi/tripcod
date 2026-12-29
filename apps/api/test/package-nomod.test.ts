import test from "node:test";
import assert from "node:assert/strict";
import { paidChargeFor } from "../src/lib/package-nomod.js";

const pay = { amount: "150.00", currency: "AED" } as any;

test("a paid Nomod charge in the same currency for the full amount confirms the payment", () => {
  assert.equal(paidChargeFor(pay, [{ id: "ch1", status: "paid", total: "150.000", currency: "AED" }])?.id, "ch1");
  assert.equal(paidChargeFor(pay, [{ id: "ch2", status: "paid", total: "155.000", currency: "aed" }])?.id, "ch2");   // service fee / tip on top
  assert.equal(paidChargeFor(pay, [{ id: "ch3", status: "refunded", total: "150", currency: "AED" }])?.id, "ch3");   // it was paid, then refunded
});

test("unpaid, failed, partial or other-currency charges don't count", () => {
  for (const status of ["created", "authorised", "failed", "cancelled", "disputed"]) {
    assert.equal(paidChargeFor(pay, [{ id: "x", status, total: "150", currency: "AED" }]), null, status);
  }
  assert.equal(paidChargeFor(pay, [{ id: "x", status: "paid", total: "100", currency: "AED" }]), null);
  assert.equal(paidChargeFor(pay, [{ id: "x", status: "paid", total: "150", currency: "USD" }]), null);
  assert.equal(paidChargeFor(pay, []), null);
});

test("picks the paid charge among failed attempts on the same link", () => {
  const charges = [{ id: "a", status: "failed", total: "150", currency: "AED" }, { id: "b", status: "paid", total: "150", currency: "AED" }];
  assert.equal(paidChargeFor(pay, charges)?.id, "b");
});
