import test from "node:test";
import assert from "node:assert/strict";
import { addDays, buildQuote, nextPaymentDue, outstanding, refundFor, slugify, PackageError, type LoadedPackage, type PackageBookingRow } from "../src/lib/packages.js";

const today = new Date().toISOString().slice(0, 10);

function loaded(over: Partial<LoadedPackage["pkg"]> = {}, depOver: Record<string, unknown> = {}): LoadedPackage {
  const pkg = {
    id: "pkg1", tenantId: "t1", slug: "baku-5n", status: "PUBLISHED", type: "FIXED_DEPARTURE", title: "Baku 5N", subtitle: null,
    category: "HOLIDAY", destinations: ["Baku"], countryCodes: ["AZ"], departureCity: "Dubai", nights: 5, days: 6,
    overview: null, highlights: [], inclusions: [], exclusions: [], terms: null,
    cancellationPolicy: [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: 15, refundPercent: 50 }, { daysBefore: 0, refundPercent: 0 }],
    heroImage: null, gallery: [], mapPoints: [], baseCurrency: "AED", fromPrice: "2000", taxPercent: "5",
    allowDeposit: true, depositType: "PERCENT", depositValue: "25", balanceDueDays: 30, minAdvanceDays: 3, minPax: 1, maxPax: 10,
    agentCommissionPercent: "10", b2cVisible: true, b2bVisible: true, apiVisible: true, featured: false, sortOrder: 0,
    seoTitle: null, seoDescription: null, translations: {}, viewCount: 0, createdById: null, publishedAt: null,
    createdAt: new Date(), updatedAt: new Date(), ...over,
  } as LoadedPackage["pkg"];
  const departure = {
    id: "dep1", packageId: "pkg1", startDate: addDays(today, 60), endDate: addDays(today, 65), seatsTotal: 10, seatsSold: 2, seatsHeld: 1,
    status: "OPEN", priceAdjustmentPercent: "0", note: null, createdAt: new Date(), ...depOver,
  } as LoadedPackage["departures"][number];
  const price = (roomType: "SINGLE" | "TWIN" | "TRIPLE", adult: string) => ({
    id: roomType, packageId: "pkg1", currency: "AED" as const, roomType, adultPrice: adult, childWithBedPrice: "1500", childNoBedPrice: "800", infantPrice: "200",
  });
  return {
    pkg, days: [], departures: [departure],
    prices: [price("TWIN", "2000"), price("SINGLE", "2800"), price("TRIPLE", "1900")],
    addons: [
      { id: "visa", packageId: "pkg1", name: "Visa", description: null, pricing: "PER_PERSON", prices: { AED: 100 }, isActive: true, sortOrder: 0 },
      { id: "car", packageId: "pkg1", name: "Private transfer", description: null, pricing: "PER_BOOKING", prices: { AED: 300 }, isActive: true, sortOrder: 1 },
    ],
  };
}

const twin = { roomType: "TWIN" as const, adults: 2, childrenWithBed: 0, childrenNoBed: 0, infants: 0 };

test("quote: twin room, add-ons and tax are priced by the server", () => {
  const q = buildQuote(loaded(), { currency: "AED", departureId: "dep1", rooms: [{ ...twin, childrenNoBed: 1, infants: 1 }], addons: [{ addonId: "visa" }, { addonId: "car" }] });
  // 2×2000 + 800 + 200 + visa 3×100 + car 300 = 5600; tax 5% = 280
  assert.equal(q.subtotal, 5600);
  assert.equal(q.tax, 280);
  assert.equal(q.total, 5880);
  assert.equal(q.paxCount, 3);                 // infants do not take a seat
  assert.equal(q.dueNow, 5880);
  assert.equal(q.agentCommission, 0);
});

test("quote: departure price adjustment applies per person", () => {
  const q = buildQuote(loaded({ taxPercent: "0" }, { priceAdjustmentPercent: "10" }), { currency: "AED", departureId: "dep1", rooms: [twin] });
  assert.equal(q.total, 4400);
});

test("quote: deposit plan and balance due date", () => {
  const q = buildQuote(loaded({ taxPercent: "0" }), { currency: "AED", departureId: "dep1", rooms: [twin], paymentPlan: "DEPOSIT" });
  assert.equal(q.paymentPlan, "DEPOSIT");
  assert.equal(q.depositAmount, 1000);
  assert.equal(q.dueNow, 1000);
  assert.equal(q.balanceDueDate, addDays(addDays(today, 60), -30));
});

test("quote: no deposit when travel is inside the balance window", () => {
  assert.throws(
    () => buildQuote(loaded({}, { startDate: addDays(today, 20), endDate: addDays(today, 25) }), { currency: "AED", departureId: "dep1", rooms: [twin], paymentPlan: "DEPOSIT" }),
    (e: unknown) => e instanceof PackageError && e.code === "DEPOSIT_TOO_LATE",
  );
});

test("quote: agent commission comes off the pre-tax amount", () => {
  const q = buildQuote(loaded(), { currency: "AED", departureId: "dep1", rooms: [twin] }, { agentCommission: true });
  assert.equal(q.total, 4200);
  assert.equal(q.agentCommission, 400);
  assert.equal(q.agentNetAmount, 3800);
});

test("quote: seats, occupancy and currency are validated", () => {
  const code = (fn: () => unknown) => { try { fn(); return "OK"; } catch (e) { return (e as PackageError).code; } };
  const base = { currency: "AED", departureId: "dep1" };
  assert.equal(code(() => buildQuote(loaded({}, { seatsSold: 9 }), { ...base, rooms: [twin] })), "DEPARTURE_SOLD_OUT");
  assert.equal(code(() => buildQuote(loaded(), { ...base, rooms: [{ ...twin, adults: 3 }] })), "ROOM_INVALID");
  assert.equal(code(() => buildQuote(loaded(), { ...base, rooms: [{ ...twin, adults: 1, childrenWithBed: 1 }] })), "OK");
  assert.equal(code(() => buildQuote(loaded(), { ...base, currency: "INR", rooms: [twin] })), "PRICE_UNAVAILABLE");
  assert.equal(code(() => buildQuote(loaded({}, { startDate: addDays(today, -1) }), { ...base, rooms: [twin] })), "DEPARTURE_CLOSED");
  assert.equal(code(() => buildQuote(loaded({ type: "CUSTOM_QUOTE" }), { ...base, rooms: [twin] })), "PACKAGE_QUOTE_ONLY");
});

test("quote: flexible packages need a date after the minimum notice", () => {
  const pkg = loaded({ type: "FLEXIBLE", minAdvanceDays: 5 });
  assert.throws(() => buildQuote(pkg, { currency: "AED", travelDate: addDays(today, 2), rooms: [twin] }), (e: unknown) => (e as PackageError).code === "TRAVEL_DATE_TOO_SOON");
  const q = buildQuote(pkg, { currency: "AED", travelDate: addDays(today, 10), rooms: [twin] });
  assert.equal(q.departureId, null);
  assert.equal(q.returnDate, addDays(addDays(today, 10), 5));
});

function booking(over: Partial<PackageBookingRow> = {}) {
  return {
    totalAmount: "4000.00", agentCommission: "0", paidAmount: "0", depositAmount: "1000.00", paymentPlan: "DEPOSIT",
    status: "HELD", travelDate: addDays(today, 40), ...over,
  } as PackageBookingRow;
}

test("payments: deposit first, then the balance", () => {
  assert.deepEqual(nextPaymentDue(booking()), { kind: "DEPOSIT", amount: 1000 });
  assert.deepEqual(nextPaymentDue(booking({ paidAmount: "1000", status: "CONFIRMED" })), { kind: "BALANCE", amount: 3000 });
  assert.equal(nextPaymentDue(booking({ paidAmount: "4000", status: "CONFIRMED" })), null);
  assert.equal(outstanding(booking({ agentCommission: "400", paidAmount: "1000" })), 2600);
});

test("refunds follow the cancellation tiers", () => {
  const policy = [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: 15, refundPercent: 50 }, { daysBefore: 0, refundPercent: 0 }];
  assert.deepEqual(refundFor(booking({ paidAmount: "4000" }), policy), { refundPercent: 90, refundAmount: 3600 });
  assert.deepEqual(refundFor(booking({ paidAmount: "4000", travelDate: addDays(today, 20) }), policy), { refundPercent: 50, refundAmount: 2000 });
  assert.deepEqual(refundFor(booking({ paidAmount: "4000", travelDate: addDays(today, 3) }), policy), { refundPercent: 0, refundAmount: 0 });
  assert.deepEqual(refundFor(booking({ paidAmount: "0" }), policy), { refundPercent: 0, refundAmount: 0 });
});

test("slugify makes clean URLs", () => {
  assert.equal(slugify("Baku & Gabala — 5 Nights!"), "baku-gabala-5-nights");
  assert.equal(slugify("   "), "package");
});

// ── International pricing (0014) ─────────────────────────────────────────────
import { applicableRules, costFor, promoProblem, type PromoRow } from "../src/lib/packages.js";

function promo(over: Partial<PromoRow> = {}): PromoRow {
  return {
    id: "pr1", tenantId: "t1", code: "SAVE10", description: null, discountType: "PERCENT", value: "10", currency: null,
    minPax: 1, minAmount: "0", packageIds: [], validFrom: null, validTo: null, maxUses: null, usedCount: 0, isActive: true,
    createdAt: new Date(), ...over,
  } as PromoRow;
}

test("rules: best early-bird, group and low-seat surge apply to the package price only", () => {
  const pkg = loaded({ taxPercent: "0", pricingRules: [
    { type: "EARLY_BIRD", minDaysBefore: 30, percent: -5 }, { type: "EARLY_BIRD", minDaysBefore: 45, percent: -10 },
    { type: "GROUP", minPax: 4, percent: -3 }, { type: "LOW_SEATS", maxSeatsLeft: 3, percent: 8 },
  ] } as never);
  const q = buildQuote(pkg, { currency: "AED", departureId: "dep1", rooms: [twin], addons: [{ addonId: "car" }] });
  // base 4000; early-bird -10% = -400; add-on 300 not discounted
  assert.deepEqual(q.appliedRules, ["Early-bird (-10%)"]);
  assert.equal(q.total, 3900);
  assert.deepEqual(applicableRules(pkg.pkg, { daysBefore: 10, seatsLeft: 2, pax: 4 }).map((r) => r.percent), [8, -3]);
});

test("promo: percent and fixed codes, with their conditions", () => {
  const pkg = loaded({ taxPercent: "5" });
  const q = buildQuote(pkg, { currency: "AED", departureId: "dep1", rooms: [twin] }, { promo: promo() });
  assert.equal(q.discountAmount, 400);
  assert.equal(q.promoCode, "SAVE10");
  assert.equal(q.total, 3780);            // (4000 − 400) × 1.05
  const fixed = buildQuote(pkg, { currency: "AED", departureId: "dep1", rooms: [twin] }, { promo: promo({ discountType: "FIXED", value: "250", currency: "AED" }) });
  assert.equal(fixed.discountAmount, 250);
  const ctx = { packageId: "pkg1", currency: "AED", pax: 2, amount: 4000, today: "2026-06-01" };
  assert.equal(promoProblem(promo({ validTo: "2026-05-31" }), ctx), "This promo code has expired");
  assert.equal(promoProblem(promo({ maxUses: 5, usedCount: 5 }), ctx), "This promo code has been fully used");
  assert.equal(promoProblem(promo({ packageIds: ["other"] }), ctx), "This promo code does not apply to this package");
  assert.equal(promoProblem(promo({ discountType: "FIXED", currency: "INR" }), ctx), "This promo code only works for INR bookings");
  assert.equal(promoProblem(promo(), ctx), null);
  assert.throws(() => buildQuote(pkg, { currency: "AED", departureId: "dep1", rooms: [twin] }, { promo: promo({ isActive: false }) }),
    (e: unknown) => (e as PackageError).code === "PROMO_INVALID");
});

test("hotel upgrade is per person; GST and TCS for INR packages", () => {
  const base = loaded({ taxPercent: "0", hotelTiers: [{ code: "DELUXE", name: "4★ Deluxe", supplements: { AED: 350 } }] } as never);
  const q = buildQuote(base, { currency: "AED", departureId: "dep1", rooms: [twin], hotelTier: "DELUXE" });
  assert.equal(q.total, 4700);
  assert.equal(q.hotelTier, "DELUXE");
  assert.throws(() => buildQuote(base, { currency: "AED", departureId: "dep1", rooms: [twin], hotelTier: "LUX" }), (e: unknown) => (e as PackageError).code === "HOTEL_TIER_INVALID");

  const inr = loaded({ taxPercent: "5", taxMode: "GST_INDIA", tcsApplicable: true, tcsPercent: "5" } as never);
  inr.prices = inr.prices.map((p) => ({ ...p, currency: "INR" as const }));
  const g = buildQuote(inr, { currency: "INR", departureId: "dep1", rooms: [twin] });
  // 4000 + GST 200 = 4200; TCS 5% of 4200 = 210
  assert.equal(g.tax, 200);
  assert.equal(g.tcsAmount, 210);
  assert.equal(g.total, 4410);
  assert.ok(g.lines.some((l) => l.label.startsWith("GST (5%)")));
  assert.equal(costFor({ costs: { INR: { perPerson: 1500, perBooking: 200 } } }, "INR", 2), 3200);
});
