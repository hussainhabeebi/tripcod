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
