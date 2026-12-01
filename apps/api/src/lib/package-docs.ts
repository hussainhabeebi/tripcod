// Printable travel documents for package bookings: voucher, tax invoice and
// itinerary. Plain HTML with print CSS (A4); customers "Save as PDF" from the
// browser. All text is escaped; dir="auto" keeps Arabic names readable.

import type { packageItineraryDays, packagePayments, tourPackages } from "@tripcod/db/schema";
import { allocateRooms, invoiceBreakdown, travellerName, type PackageOpsSettings } from "./package-ops.js";
import { bookingView, type PackageBookingRow } from "./packages.js";

export type DocKind = "voucher" | "invoice" | "itinerary";
export const DOC_KINDS: DocKind[] = ["voucher", "invoice", "itinerary"];

type Pkg = typeof tourPackages.$inferSelect;
type Day = typeof packageItineraryDays.$inferSelect;
type Payment = typeof packagePayments.$inferSelect;

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
const money = (n: number, cur: string) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur }).format(n); } catch { return `${cur} ${n.toFixed(2)}`; } };
const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const addDaysIso = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const MEALS: Record<string, string> = { B: "Breakfast", L: "Lunch", D: "Dinner" };
const ROOM: Record<string, string> = { SINGLE: "Single", TWIN: "Twin / double", TRIPLE: "Triple" };

function page(title: string, body: string, s: PackageOpsSettings) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
body { margin: 0; background: #f4f6fa; color: #0f172a; font: 14px/1.5 Inter, Arial, Helvetica, sans-serif; }
.sheet { max-width: 210mm; margin: 16px auto; background: #fff; padding: 28px 32px; border-radius: 10px; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 3px solid #4B4D4F; padding-bottom: 14px; margin-bottom: 18px; }
header img { height: 34px; }
h1 { font-size: 22px; margin: 0 0 2px; } h2 { font-size: 15px; margin: 22px 0 8px; color: #4B4D4F; text-transform: uppercase; letter-spacing: .06em; }
.muted { color: #64748b; font-size: 12px; } .right { text-align: end; } .badge { display: inline-block; background: #FFB005; color: #2F3032; font-weight: 700; border-radius: 999px; padding: 2px 10px; font-size: 12px; }
table { width: 100%; border-collapse: collapse; } th, td { text-align: start; padding: 7px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
th { font-size: 11px; text-transform: uppercase; color: #64748b; letter-spacing: .04em; } td.num, th.num { text-align: end; white-space: nowrap; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; } .grid div span { display: block; }
.day { border-inline-start: 3px solid #FFB005; padding: 4px 0 4px 14px; margin: 0 0 14px; break-inside: avoid; }
.total td { font-weight: 700; border-top: 2px solid #0f172a; } .note { background: #fff8e6; border: 1px solid #ffd98a; border-radius: 8px; padding: 10px 12px; font-size: 13px; }
.print { position: fixed; inset-block-start: 12px; inset-inline-end: 12px; background: #4B4D4F; color: #fff; border: 0; border-radius: 8px; padding: 9px 14px; font-weight: 700; cursor: pointer; }
footer { margin-top: 26px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
@media print { body { background: #fff; } .sheet { box-shadow: none; margin: 0; padding: 0; max-width: none; } .print { display: none; } }
@media (max-width: 640px) { .sheet { padding: 18px; border-radius: 0; margin: 0; } .grid { grid-template-columns: 1fr; } header { flex-direction: column; } }
</style></head><body>
<button class="print" onclick="window.print()">Print / Save as PDF</button>
<main class="sheet">${body}
<footer dir="auto">${esc(s.companyName)}${s.companyAddress ? ` · ${esc(s.companyAddress)}` : ""}${s.supportPhone ? ` · Support ${esc(s.supportPhone)}` : ""} · tripcod.com</footer>
</main></body></html>`;
}

function head(title: string, b: PackageBookingRow, extra = "") {
  return `<header><div><img src="https://tripcod.com/logo.png" alt="Tripcod"><div class="muted" style="margin-top:8px">${extra}</div></div>
<div class="right"><h1>${esc(title)}</h1><div>Booking <strong>${esc(b.reference)}</strong></div><div class="muted">${esc(b.status)} · ${esc(b.paymentStatus.replace(/_/g, " "))}</div></div></header>`;
}

function tripFacts(b: PackageBookingRow) {
  return `<div class="grid">
<div><span class="muted">Package</span><strong dir="auto">${esc(b.packageTitle)}</strong></div>
<div><span class="muted">Travel dates</span><strong>${longDate(b.travelDate)} – ${longDate(b.returnDate)}</strong></div>
<div><span class="muted">Lead traveller</span><span dir="auto">${esc(b.contactName)}</span></div>
<div><span class="muted">Contact</span><span>${esc(b.contactEmail)} · ${esc(b.contactPhone)}</span></div>
<div><span class="muted">Travellers</span><span>${b.paxCount}${b.hotelTier ? ` · hotel option ${esc(b.hotelTier)}` : ""}</span></div>
${b.specialRequests ? `<div><span class="muted">Special requests</span><span dir="auto">${esc(b.specialRequests)}</span></div>` : ""}
</div>`;
}

export function renderVoucher(b: PackageBookingRow, pkg: Pkg | null, days: Day[], s: PackageOpsSettings) {
  const rooms = allocateRooms(b.rooms ?? [], b.travellers ?? []);
  const hotels = days.filter((d) => d.hotelName).map((d) => `<tr><td>Day ${d.dayNumber}<div class="muted">${longDate(addDaysIso(b.travelDate, d.dayNumber - 1))}</div></td><td dir="auto">${esc(d.hotelName)}${d.hotelStars ? ` ${"★".repeat(d.hotelStars)}` : ""}</td><td>${(d.meals ?? []).map((m) => MEALS[m]).join(", ") || "—"}</td></tr>`).join("");
  const body = `${head("Travel voucher", b, '<span class="badge">Please carry this voucher</span>')}
${tripFacts(b)}
<h2>Rooms &amp; travellers</h2>
<table><thead><tr><th>Room</th><th>Type</th><th>Guests</th></tr></thead><tbody>
${rooms.map((r) => `<tr><td>${r.room}</td><td>${ROOM[r.roomType] ?? esc(r.roomType)}</td><td dir="auto">${r.occupants.map((t) => `${esc(travellerName(t))} <span class="muted">(${t.type.toLowerCase()})</span>`).join("<br>") || '<span class="muted">Names to be confirmed</span>'}</td></tr>`).join("")}
</tbody></table>
${hotels ? `<h2>Hotels &amp; meals</h2><table><thead><tr><th>Night</th><th>Hotel</th><th>Meals</th></tr></thead><tbody>${hotels}</tbody></table>` : ""}
${(b.addons ?? []).length ? `<h2>Extras</h2><ul>${b.addons.map((a) => `<li dir="auto">${esc(a.name)} × ${a.quantity}</li>`).join("")}</ul>` : ""}
${pkg?.inclusions?.length ? `<h2>Included</h2><ul>${pkg.inclusions.map((i) => `<li dir="auto">${esc(i)}</li>`).join("")}</ul>` : ""}
<h2>Emergency contact</h2>
<p class="note">${s.emergencyPhone ? `24/7 emergency line: <strong>${esc(s.emergencyPhone)}</strong><br>` : ""}${s.supportPhone ? `Support: ${esc(s.supportPhone)}<br>` : ""}Quote booking reference <strong>${esc(b.reference)}</strong> when you call.</p>`;
  return page(`Voucher ${b.reference}`, body, s);
}

export function renderItinerary(b: PackageBookingRow, pkg: Pkg | null, days: Day[], s: PackageOpsSettings) {
  const body = `${head("Itinerary", b)}
${tripFacts(b)}
${pkg?.overview ? `<h2>Overview</h2><p dir="auto">${esc(pkg.overview)}</p>` : ""}
<h2>Day by day</h2>
${days.map((d) => `<div class="day"><strong dir="auto">Day ${d.dayNumber} · ${longDate(addDaysIso(b.travelDate, d.dayNumber - 1))}: ${esc(d.title)}</strong>
${d.description ? `<p dir="auto" style="margin:4px 0">${esc(d.description)}</p>` : ""}
${d.activities?.length ? `<div class="muted" dir="auto">${d.activities.map(esc).join(" · ")}</div>` : ""}
<div class="muted">${d.hotelName ? `Stay: ${esc(d.hotelName)}${d.hotelStars ? ` ${"★".repeat(d.hotelStars)}` : ""}` : ""}${(d.meals ?? []).length ? ` · Meals: ${d.meals.map((m) => MEALS[m]).join(", ")}` : ""}</div></div>`).join("") || '<p class="muted">The detailed itinerary will be shared before travel.</p>'}
${pkg?.exclusions?.length ? `<h2>Not included</h2><ul>${pkg.exclusions.map((i) => `<li dir="auto">${esc(i)}</li>`).join("")}</ul>` : ""}`;
  return page(`Itinerary ${b.reference}`, body, s);
}

export function renderInvoice(b: PackageBookingRow, pkg: Pkg | null, payments: Payment[], s: PackageOpsSettings) {
  const v = bookingView(b);
  const br = invoiceBreakdown(b.priceLines ?? []);
  const mode = pkg?.taxMode ?? "NONE";
  const title = mode === "GST_INDIA" ? "Tax invoice (GST)" : mode === "VAT_UAE" ? "Tax invoice (VAT)" : "Invoice";
  const taxId = mode === "GST_INDIA" ? `GSTIN: ${s.gstin || "to be added in Admin → Package settings"}` : mode === "VAT_UAE" ? `TRN: ${s.trn || "to be added in Admin → Package settings"}` : "";
  const paid = payments.filter((p) => p.status === "SUCCESS" && p.kind !== "REFUND");
  const refunds = payments.filter((p) => p.status === "SUCCESS" && p.kind === "REFUND");
  const row = (label: string, amount: number, cls = "") => `<tr class="${cls}"><td colspan="3" dir="auto">${esc(label)}</td><td class="num">${money(amount, b.currency)}</td></tr>`;
  const body = `${head(title, b, `${esc(s.companyName)}${taxId ? `<br>${esc(taxId)}` : ""}${s.companyAddress ? `<br>${esc(s.companyAddress)}` : ""}`)}
<div class="grid">
<div><span class="muted">Invoice number</span><strong>INV-${esc(b.reference.replace(/^TCP-/, ""))}</strong></div>
<div><span class="muted">Invoice date</span><strong>${longDate((b.confirmedAt ?? b.createdAt).toISOString())}</strong></div>
<div><span class="muted">Billed to</span><span dir="auto">${esc(b.contactName)}<br>${esc(b.contactEmail)}</span></div>
<div><span class="muted">Service</span><span dir="auto">${esc(b.packageTitle)}, ${longDate(b.travelDate)} – ${longDate(b.returnDate)}</span></div>
</div>
<h2>Charges</h2>
<table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr></thead><tbody>
${br.lines.map((l) => `<tr><td dir="auto">${esc(l.label)}</td><td class="num">${l.quantity}</td><td class="num">${money(l.unitPrice, b.currency)}</td><td class="num">${money(l.amount, b.currency)}</td></tr>`).join("")}
${row(mode === "NONE" ? "Subtotal" : "Taxable value", br.taxable)}
${br.taxLines.map((l) => row(l.label, l.amount)).join("")}
${br.tcs > 0 ? row(`${(b.priceLines ?? []).find((l) => l.label.startsWith("TCS"))?.label ?? "TCS"}`, br.tcs) : ""}
${row("Total", round(v.totalAmount), "total")}
${v.agentCommission > 0 ? row("Agent commission (deducted)", -v.agentCommission) : ""}
</tbody></table>
<h2>Payments</h2>
<table><thead><tr><th>Date</th><th>Method</th><th>Type</th><th class="num">Amount</th></tr></thead><tbody>
${paid.map((p) => `<tr><td>${longDate(p.createdAt.toISOString())}</td><td>${esc(p.gateway === "AGENT_WALLET" ? "Agency wallet" : p.gateway === "MANUAL" ? "Bank / cash" : (p.gateway as string) === "STRIPE" ? "Card (Stripe)" : "Card / online")}</td><td>${esc(p.kind.toLowerCase())}</td><td class="num">${money(Number(p.amount), b.currency)}</td></tr>`).join("") || '<tr><td colspan="4" class="muted">No payments yet</td></tr>'}
${refunds.map((p) => `<tr><td>${longDate(p.createdAt.toISOString())}</td><td colspan="2">Refund</td><td class="num">−${money(Number(p.amount), b.currency)}</td></tr>`).join("")}
<tr class="total"><td colspan="3">Paid</td><td class="num">${money(v.paidAmount, b.currency)}</td></tr>
${v.outstandingAmount > 0 && b.status !== "CANCELLED" ? `<tr class="total"><td colspan="3">Balance due${b.balanceDueDate ? ` by ${longDate(b.balanceDueDate)}` : ""}</td><td class="num">${money(v.outstandingAmount, b.currency)}</td></tr>` : ""}
</tbody></table>
${br.tcs > 0 ? '<p class="note">TCS is collected under section 206C(1G) of the Income-tax Act and can be claimed as credit in your income tax return.</p>' : ""}
${mode === "GST_INDIA" ? '<p class="muted">GST is charged on the tour package as applicable (CGST + SGST for intra-state, IGST for inter-state supply).</p>' : ""}
<p class="muted">This is a computer-generated invoice and does not require a signature.</p>`;
  return page(`${title} ${b.reference}`, body, s);
}

const round = (n: number) => Math.round(n * 100) / 100;

export function renderDocument(kind: DocKind, ctx: { booking: PackageBookingRow; pkg: Pkg | null; days: Day[]; payments: Payment[]; settings: PackageOpsSettings }) {
  if (kind === "voucher") return renderVoucher(ctx.booking, ctx.pkg, ctx.days, ctx.settings);
  if (kind === "itinerary") return renderItinerary(ctx.booking, ctx.pkg, ctx.days, ctx.settings);
  return renderInvoice(ctx.booking, ctx.pkg, ctx.payments, ctx.settings);
}
