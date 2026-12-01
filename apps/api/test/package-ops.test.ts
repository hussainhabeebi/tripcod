import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyStripeSignature, toMinorUnits, timingSafeEqual } from "../src/lib/stripe.js";
import { alertKey, allocateRooms, anonymiseProblem, cashbackAmount, csvCell, invoiceBreakdown, toCsv } from "../src/lib/package-ops.js";
import { renderDocument } from "../src/lib/package-docs.js";
import { DEFAULT_PACKAGE_OPS_SETTINGS } from "../src/lib/package-ops.js";
import type { PackageBookingRow } from "../src/lib/packages.js";

const SECRET = "whsec_test_secret";
const sign = (t: number, body: string) => createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");

test("stripe: valid signature within tolerance passes", async () => {
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const now = 1_800_000_000;
  assert.equal(await verifyStripeSignature(SECRET, `t=${now},v1=${sign(now, body)}`, body, now), true);
  // Several v1 signatures (secret rotation): any match is enough.
  assert.equal(await verifyStripeSignature(SECRET, `t=${now},v1=deadbeef,v1=${sign(now, body)}`, body, now + 10), true);
});

test("stripe: tampered, stale or malformed signatures fail", async () => {
  const body = "{\"a\":1}";
  const now = 1_800_000_000;
  assert.equal(await verifyStripeSignature(SECRET, `t=${now},v1=${sign(now, body)}`, body + " ", now), false);
  assert.equal(await verifyStripeSignature(SECRET, `t=${now},v1=${sign(now, body)}`, body, now + 301), false);
  assert.equal(await verifyStripeSignature(SECRET, `v1=${sign(now, body)}`, body, now), false);
  assert.equal(await verifyStripeSignature(SECRET, null, body, now), false);
  assert.equal(await verifyStripeSignature("other", `t=${now},v1=${sign(now, body)}`, body, now), false);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(toMinorUnits(1286.255), 128626);
});

test("csv: quoting and formula injection protection", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('He said "hi", ok'), '"He said ""hi"", ok"');
  assert.equal(csvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell("+971500000000"), "'+971500000000");
  assert.equal(csvCell(null), "");
  assert.equal(toCsv([["a", 1], ["b\nc", 2]]), 'a,1\r\n"b\nc",2\r\n');
});

const lines = [
  { label: "Adult, twin sharing", quantity: 2, unitPrice: 2000, amount: 4000, kind: "BASE" as const },
  { label: "Early-bird (-10%)", quantity: 1, unitPrice: -400, amount: -400, kind: "ADJUSTMENT" as const },
  { label: "Visa", quantity: 2, unitPrice: 100, amount: 200, kind: "ADDON" as const },
  { label: "Promo SUMMER", quantity: 1, unitPrice: -300, amount: -300, kind: "DISCOUNT" as const },
  { label: "GST (5%)", quantity: 1, unitPrice: 175, amount: 175, kind: "TAX" as const },
  { label: "TCS (5%, claimable in your tax return)", quantity: 1, unitPrice: 183.75, amount: 183.75, kind: "TAX" as const },
];

test("invoice breakdown separates taxable value, GST, TCS and discount", () => {
  const b = invoiceBreakdown(lines);
  assert.equal(b.taxable, 3500);
  assert.equal(b.tax, 175);
  assert.equal(b.tcs, 183.75);
  assert.equal(b.discount, 300);
  assert.equal(b.total, 3858.75);
  assert.equal(b.taxLines.length, 1);
  assert.equal(cashbackAmount({ totalAmount: "3858.75", priceLines: lines }, 2), 70);
  assert.equal(cashbackAmount({ totalAmount: "3858.75", priceLines: lines }, 50), 700);   // capped at 20%
});

test("privacy: data can be deleted only when nothing is pending", () => {
  assert.equal(anonymiseProblem({ status: "COMPLETED", paymentStatus: "PAID", anonymizedAt: null }), null);
  assert.equal(anonymiseProblem({ status: "EXPIRED", paymentStatus: "UNPAID", anonymizedAt: null }), null);
  assert.match(anonymiseProblem({ status: "CONFIRMED", paymentStatus: "PAID", anonymizedAt: null })!, /still active/);
  assert.match(anonymiseProblem({ status: "CANCELLED", paymentStatus: "REFUND_PENDING", anonymizedAt: null })!, /refund/);
  assert.match(anonymiseProblem({ status: "CANCELLED", paymentStatus: "REFUNDED", anonymizedAt: new Date() })!, /already/);
});

test("alert keys dedupe per kind, item and day", () => {
  assert.equal(alertKey("low", "dep1", "2027-01-02"), "pkg_alert:low:dep1:2027-01-02");
  assert.notEqual(alertKey("low", "dep1", "2027-01-02"), alertKey("low", "dep1", "2027-01-03"));
  assert.notEqual(alertKey("low", "dep1", "2027-01-02"), alertKey("overdue", "dep1", "2027-01-02"));
});

test("rooms are filled with adults, then children, then infants", () => {
  const t = (type: "ADULT" | "CHILD" | "INFANT", firstName: string) => ({ type, firstName, lastName: "X" });
  const rooms = allocateRooms(
    [{ roomType: "TWIN", adults: 2, childrenWithBed: 0, childrenNoBed: 1, infants: 0 }, { roomType: "SINGLE", adults: 1, childrenWithBed: 0, childrenNoBed: 0, infants: 1 }],
    [t("ADULT", "A1"), t("ADULT", "A2"), t("ADULT", "A3"), t("CHILD", "C1"), t("INFANT", "I1")],
  );
  assert.deepEqual(rooms.map((r) => r.occupants.map((o) => o.firstName)), [["A1", "A2", "C1"], ["A3", "I1"]]);
});

test("documents escape customer text and show tax lines", () => {
  const booking = {
    id: "b1", reference: "TCP-ABC1234", status: "CONFIRMED", paymentStatus: "PAID", packageTitle: "Baku <script>",
    travelDate: "2027-03-05", returnDate: "2027-03-10", contactName: "Asha \"A\" <b>", contactEmail: "a@x.com", contactPhone: "+971",
    paxCount: 2, hotelTier: null, specialRequests: null, rooms: [{ roomType: "TWIN", adults: 2, childrenWithBed: 0, childrenNoBed: 0, infants: 0 }],
    travellers: [], addons: [], priceLines: lines, totalAmount: "3858.75", agentCommission: "0", paidAmount: "3858.75",
    depositAmount: "0", refundAmount: "0", discountAmount: "300", tcsAmount: "183.75", currency: "INR", paymentPlan: "FULL",
    balanceDueDate: null, confirmedAt: new Date("2027-01-01T00:00:00Z"), createdAt: new Date("2027-01-01T00:00:00Z"),
  } as unknown as PackageBookingRow;
  const html = renderDocument("invoice", { booking, pkg: { taxMode: "GST_INDIA" } as never, days: [], payments: [], settings: { ...DEFAULT_PACKAGE_OPS_SETTINGS, gstin: "29ABCDE1234F1Z5" } });
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("Baku &lt;script&gt;"));
  assert.ok(html.includes("GSTIN: 29ABCDE1234F1Z5"));
  assert.ok(html.includes("206C(1G)"));
  const voucher = renderDocument("voucher", { booking, pkg: null, days: [], payments: [], settings: DEFAULT_PACKAGE_OPS_SETTINGS });
  assert.ok(voucher.includes("Asha &quot;A&quot; &lt;b&gt;"));
});
