import test from "node:test";
import assert from "node:assert/strict";
import { cardCharge, cardChargeLabel, cardChargesFor, readCardCharges, DEFAULT_CARD_CHARGES } from "../src/lib/card-charges.js";

const NOMOD_INTL = { ratePct: 2.87, fixedAed: 1, vatPct: 5 };

// What we keep after Nomod deducts its fee (plus VAT on the fee) from `paid`.
const netAfterNomod = (paid: number, fixed: number, cfg = NOMOD_INTL) =>
  paid - (paid * cfg.ratePct / 100 + fixed) * (1 + cfg.vatPct / 100);

test("AED payment: card charge covers Nomod's fee and VAT in full", () => {
  const fee = cardCharge(1000, "AED", NOMOD_INTL, null);
  assert.equal(fee, 32.16);
  const net = netAfterNomod(1000 + fee, 1);
  assert.ok(net >= 1000 && net < 1000.01, `net ${net}`);
});

test("INR payment: fixed AED fee converted at the AED rate", () => {
  const fee = cardCharge(10000, "INR", NOMOD_INTL, 24);
  const net = netAfterNomod(10000 + fee, 24);
  assert.ok(net >= 10000 && net < 10000.01, `net ${net}`);
  assert.equal(fee, 336.7);
});

test("INR without an AED rate still covers the percentage", () => {
  const fee = cardCharge(10000, "INR", NOMOD_INTL, null);
  assert.ok(netAfterNomod(10000 + fee, 0) >= 10000);
  assert.ok(fee < cardCharge(10000, "INR", NOMOD_INTL, 24));
});

test("a plain 'amount × rate' would fall short", () => {
  const naive = 1000 * 0.0287 * 1.05 + 1.05;
  assert.ok(netAfterNomod(1000 + naive, 1) < 1000);
});

test("zero or negative amounts carry no charge", () => {
  assert.equal(cardCharge(0, "AED", NOMOD_INTL, null), 0);
  assert.equal(cardCharge(-5, "AED", NOMOD_INTL, null), 0);
});

test("settings: off by default, Nomod international rate, bad values ignored", () => {
  assert.deepEqual(readCardCharges(null), DEFAULT_CARD_CHARGES);
  const s = readCardCharges({ cardCharges: { enabled: true, agencies: false, ratePct: "abc", fixedAed: 2, vatPct: 99 } });
  assert.equal(s.enabled, true);
  assert.equal(s.ratePct, 2.87);
  assert.equal(s.fixedAed, 2);
  assert.equal(s.vatPct, 5);
  assert.equal(cardChargesFor(s, "customers"), true);
  assert.equal(cardChargesFor(s, "agencies"), false);
  assert.equal(cardChargesFor(readCardCharges(null), "customers"), false);
});

test("label", () => {
  assert.equal(cardChargeLabel(NOMOD_INTL), "2.87% + AED 1.00 + 5% VAT");
});
