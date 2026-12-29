// Tour-package operations: tenant package settings, pure helpers (CSV,
// invoice breakdown, privacy eligibility, alert keys, room allocation),
// customer messages (email + optional WhatsApp) and the cron jobs.

import { and, asc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { Db } from "@tripcod/db";
import {
  packageBookings, packageDepartures, packageEvents, packageWaitlist, tourPackages, packageItineraryDays,
  type PackageQuoteLine, type PackageRoomSelection, type PackageTraveller,
} from "@tripcod/db/schema";
import type { Env } from "../types.js";
import { emailLayout, getEmailSettings, sendMail } from "./email.js";
import { API_URL, notifyCustomer } from "./customer-notify.js";
import { creditWallet, getOrCreateCustomerWallet } from "./customer-wallet.js";
import { getFx } from "./fx.js";
import { SITE_URL, addDays, customerBookingUrl, outstanding, round2, seatsLeft, type PackageBookingRow } from "./packages.js";

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const todayIso = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

// ── Settings ─────────────────────────────────────────────────────────────────

export interface PackageOpsSettings {
  cashbackPercent: number;      // 0–20, credited to the customer wallet when a trip completes
  opsEmail: string;             // staff alerts (fallback: OPS_EMAIL, then the email settings' ops copy)
  whatsappEnabled: boolean;     // send confirmations / reminders on WhatsApp too
  gstin: string; trn: string;   // shown on invoices (GST_INDIA / VAT_UAE)
  companyName: string; companyAddress: string;
  supportPhone: string; emergencyPhone: string;
}

export const DEFAULT_PACKAGE_OPS_SETTINGS: PackageOpsSettings = {
  cashbackPercent: 0, opsEmail: "", whatsappEnabled: false, gstin: "", trn: "",
  companyName: "Tripcod Travel Solutions", companyAddress: "", supportPhone: "", emergencyPhone: "",
};

const settingsKey = (tenantId: string) => `admin_settings:${tenantId}:packages`;

export async function getPackageOpsSettings(env: Env, tenantId: string): Promise<PackageOpsSettings> {
  try {
    const raw = await env.TENANT_CACHE_KV.get(settingsKey(tenantId));
    return raw ? { ...DEFAULT_PACKAGE_OPS_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_PACKAGE_OPS_SETTINGS };
  } catch { return { ...DEFAULT_PACKAGE_OPS_SETTINGS }; }
}

export async function savePackageOpsSettings(env: Env, tenantId: string, s: PackageOpsSettings) {
  await env.TENANT_CACHE_KV.put(settingsKey(tenantId), JSON.stringify(s));
}

export async function opsRecipient(env: Env, tenantId: string, s?: PackageOpsSettings) {
  const settings = s ?? await getPackageOpsSettings(env, tenantId);
  if (settings.opsEmail) return settings.opsEmail;
  if (env.OPS_EMAIL) return env.OPS_EMAIL;
  try { return (await getEmailSettings(env, tenantId)).bccOps || null; } catch { return null; }
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

// CSV cell: quotes when needed and neutralises spreadsheet formulas (=, +, -, @).
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(rows: unknown[][]) {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export interface InvoiceBreakdown { taxable: number; tax: number; tcs: number; discount: number; total: number; lines: PackageQuoteLine[]; taxLines: PackageQuoteLine[] }
// Splits stored price lines into taxable value, tax (GST/VAT), TCS and discount.
export function invoiceBreakdown(lines: PackageQuoteLine[]): InvoiceBreakdown {
  const isTcs = (l: PackageQuoteLine) => l.kind === "TAX" && l.label.startsWith("TCS");
  const taxLines = lines.filter((l) => l.kind === "TAX" && !isTcs(l));
  const goods = lines.filter((l) => l.kind !== "TAX");
  const taxable = round2(goods.reduce((s, l) => s + l.amount, 0));
  const tax = round2(taxLines.reduce((s, l) => s + l.amount, 0));
  const tcs = round2(lines.filter(isTcs).reduce((s, l) => s + l.amount, 0));
  const discount = round2(-lines.filter((l) => l.kind === "DISCOUNT").reduce((s, l) => s + l.amount, 0));
  return { taxable, tax, tcs, discount, total: round2(taxable + tax + tcs), lines: goods, taxLines };
}

// Privacy deletion is only possible once nothing is pending on the booking.
export function anonymiseProblem(b: Pick<PackageBookingRow, "status" | "paymentStatus" | "anonymizedAt">): string | null {
  if (b.anonymizedAt) return "This booking's personal data has already been deleted";
  if (!["CANCELLED", "EXPIRED", "COMPLETED"].includes(b.status)) return "Your trip is still active. Personal data can be deleted after the trip is completed or cancelled. Contact support if you need help sooner.";
  if (b.paymentStatus === "REFUND_PENDING") return "A refund is still being processed for this booking. Please try again once it is complete.";
  return null;
}

export function alertKey(kind: string, id: string, day = todayIso()) {
  return `pkg_alert:${kind}:${id}:${day}`;
}

// Puts travellers into rooms in order: adults, then children, then infants per room.
export function allocateRooms(rooms: PackageRoomSelection[], travellers: PackageTraveller[]) {
  const pool = { ADULT: travellers.filter((t) => t.type === "ADULT"), CHILD: travellers.filter((t) => t.type === "CHILD"), INFANT: travellers.filter((t) => t.type === "INFANT") };
  return rooms.map((r, i) => ({
    room: i + 1, roomType: r.roomType,
    occupants: [
      ...pool.ADULT.splice(0, r.adults),
      ...pool.CHILD.splice(0, r.childrenWithBed + r.childrenNoBed),
      ...pool.INFANT.splice(0, r.infants),
    ],
  }));
}

export const travellerName = (t: PackageTraveller) => [t.title, t.firstName, t.lastName].filter(Boolean).join(" ");

export function docUrl(b: Pick<PackageBookingRow, "reference" | "accessToken">, kind: "voucher" | "invoice" | "itinerary") {
  return `${API_URL}/api/packages/ops/docs/${encodeURIComponent(b.reference)}/${kind}?t=${encodeURIComponent(b.accessToken)}`;
}

const fmt = (n: number, cur: string) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur }).format(n); } catch { return `${cur} ${n.toFixed(2)}`; } };
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

// ── Events ───────────────────────────────────────────────────────────────────

export async function recordEvent(db: Db, e: { tenantId: string; packageId?: string | null; type: "VIEW" | "QUOTE" | "BOOK_START" | "BOOKED" | "ENQUIRY"; sessionId?: string | null; affiliateCode?: string | null; meta?: Record<string, unknown> }) {
  await db.insert(packageEvents).values({
    tenantId: e.tenantId, packageId: e.packageId ?? null, type: e.type, sessionId: e.sessionId ?? null,
    affiliateCode: e.affiliateCode ?? null, meta: e.meta ?? null,
  }).catch((err) => console.error("[package-ops] event", err));
}

// ── Customer messages ────────────────────────────────────────────────────────

async function message(env: Env, db: Db, b: PackageBookingRow, m: { subject: string; title: string; body: string; rows?: [string, string][]; cta?: { label: string; href: string }; whatsapp: string; key: string; category?: "booking" | "general" }) {
  if (b.anonymizedAt) return;
  const s = await getPackageOpsSettings(env, b.tenantId);
  await notifyCustomer(env, db, b.tenantId, {
    email: b.contactEmail, phone: s.whatsappEnabled ? b.contactPhone : null,
    subject: m.subject, whatsapp: m.whatsapp, category: m.category ?? "booking", idempotencyKey: m.key,
    html: emailLayout({ title: m.title, body: m.body, rows: m.rows, cta: m.cta }),
  });
}

export async function sendDocumentsEmail(env: Env, db: Db, b: PackageBookingRow) {
  // Claim once: a second webhook delivery must not resend.
  const [claimed] = await db.update(packageBookings).set({ documentsSentAt: new Date() })
    .where(and(eq(packageBookings.id, b.id), isNull(packageBookings.documentsSentAt))).returning({ id: packageBookings.id });
  if (!claimed) return false;
  const s = await getPackageOpsSettings(env, b.tenantId);
  await message(env, db, b, {
    subject: `Your travel documents: ${b.packageTitle} (${b.reference})`,
    title: "Your travel documents",
    body: `<p>Hi ${esc(b.contactName)},</p><p>Your holiday is confirmed. Your voucher, invoice and day-by-day itinerary are ready. Open them below, or save them as PDF from your browser.</p>
<p><a href="${esc(docUrl(b, "voucher"))}">Hotel &amp; tour voucher</a><br><a href="${esc(docUrl(b, "invoice"))}">Invoice</a><br><a href="${esc(docUrl(b, "itinerary"))}">Itinerary</a></p>`,
    rows: [["Booking reference", b.reference], ["Travel dates", `${longDate(b.travelDate)} – ${longDate(b.returnDate)}`], ...(s.emergencyPhone ? [["24/7 emergency line", s.emergencyPhone] as [string, string]] : [])],
    cta: { label: "View your booking", href: customerBookingUrl(b) },
    whatsapp: `✅ Your Tripcod holiday ${b.reference} (${b.packageTitle}) is confirmed for ${longDate(b.travelDate)}.\nVoucher: ${docUrl(b, "voucher")}\nItinerary: ${docUrl(b, "itinerary")}\nManage booking: ${customerBookingUrl(b)}`,
    key: `pkg-docs:${b.id}`,
  });
  return true;
}

// ── Waitlist ─────────────────────────────────────────────────────────────────

// Emails the earliest waiting entries whose group fits the free seats.
export async function offerWaitlistSeats(env: Env, db: Db, departureId: string) {
  const [dep] = await db.select({ d: packageDepartures, slug: tourPackages.slug, title: tourPackages.title, tenantId: tourPackages.tenantId })
    .from(packageDepartures).innerJoin(tourPackages, eq(tourPackages.id, packageDepartures.packageId))
    .where(eq(packageDepartures.id, departureId)).limit(1);
  if (!dep || dep.d.status !== "OPEN" || dep.d.startDate < todayIso()) return 0;
  let free = seatsLeft(dep.d);
  if (free <= 0) return 0;
  const waiting = await db.select().from(packageWaitlist)
    .where(and(eq(packageWaitlist.departureId, departureId), eq(packageWaitlist.status, "WAITING")))
    .orderBy(asc(packageWaitlist.createdAt)).limit(50);
  let sent = 0;
  for (const w of waiting) {
    if (w.pax > free) continue;
    const [claimed] = await db.update(packageWaitlist).set({ status: "NOTIFIED", notifiedAt: new Date() })
      .where(and(eq(packageWaitlist.id, w.id), eq(packageWaitlist.status, "WAITING"))).returning({ id: packageWaitlist.id });
    if (!claimed) continue;
    free -= w.pax; sent += 1;
    const link = `${SITE_URL}/holidays/${encodeURIComponent(dep.slug)}/book?departure=${encodeURIComponent(departureId)}`;
    await sendMail(env, db, dep.tenantId, {
      to: w.email, category: "booking", idempotencyKey: `pkg-waitlist:${w.id}`,
      subject: `Seats are available: ${dep.title}, ${longDate(dep.d.startDate)}`,
      html: emailLayout({
        title: "Good news: seats are available",
        body: `<p>Hi ${esc(w.name)},</p><p>Seats have opened up on <strong>${esc(dep.title)}</strong> departing ${longDate(dep.d.startDate)}. Seats are not held for you, so book soon to secure them.</p>`,
        rows: [["Travellers on your request", String(w.pax)]],
        cta: { label: "Book now", href: link },
      }),
    }).catch(() => {});
    if (free <= 0) break;
  }
  return sent;
}

// ── Cron jobs ────────────────────────────────────────────────────────────────

async function kvOnce(env: Env, key: string, ttl = 2 * 86_400) {
  if (await env.SESSIONS_KV.get(key).catch(() => null)) return false;
  await env.SESSIONS_KV.put(key, "1", { expirationTtl: ttl }).catch(() => {});
  return true;
}

export async function staffAlerts(env: Env, db: Db) {
  const today = todayIso();
  const deps = await db.select({
    id: packageDepartures.id, startDate: packageDepartures.startDate, seatsTotal: packageDepartures.seatsTotal, seatsSold: packageDepartures.seatsSold,
    seatsHeld: packageDepartures.seatsHeld, tenantId: tourPackages.tenantId, title: tourPackages.title, minGroupSize: tourPackages.minGroupSize, alertDaysBefore: tourPackages.alertDaysBefore,
  }).from(packageDepartures).innerJoin(tourPackages, eq(tourPackages.id, packageDepartures.packageId))
    .where(and(eq(packageDepartures.status, "OPEN"), gte(packageDepartures.startDate, today), lte(packageDepartures.startDate, addDays(today, 180)))).limit(1000);
  const overdue = await db.select().from(packageBookings).where(and(
    eq(packageBookings.status, "CONFIRMED"), eq(packageBookings.paymentStatus, "PARTIALLY_PAID"), lt(packageBookings.balanceDueDate, today),
  )).limit(500);

  const byTenant = new Map<string, string[]>();
  const push = (tenantId: string, line: string) => byTenant.set(tenantId, [...(byTenant.get(tenantId) ?? []), line]);
  for (const d of deps) {
    if (d.seatsSold >= d.seatsTotal && await kvOnce(env, alertKey("full", d.id, "once"), 60 * 86_400)) push(d.tenantId, `FULL: ${d.title}, ${longDate(d.startDate)} (${d.seatsSold}/${d.seatsTotal} sold)`);
    if (d.minGroupSize > 0 && d.seatsSold < d.minGroupSize && d.startDate <= addDays(today, d.alertDaysBefore) && await kvOnce(env, alertKey("low", d.id))) {
      push(d.tenantId, `BELOW MINIMUM: ${d.title}, ${longDate(d.startDate)}: ${d.seatsSold} sold, minimum ${d.minGroupSize}`);
    }
  }
  for (const b of overdue) {
    if (await kvOnce(env, alertKey("overdue", b.id))) push(b.tenantId, `BALANCE OVERDUE: ${b.reference} ${b.contactName}, ${fmt(outstanding(b), b.currency)} was due ${longDate(b.balanceDueDate!)}`);
  }
  let sent = 0;
  for (const [tenantId, lines] of byTenant) {
    const to = await opsRecipient(env, tenantId);
    if (!to) continue;
    await sendMail(env, db, tenantId, {
      to, category: "alert", subject: `Holiday packages: ${lines.length} alert${lines.length === 1 ? "" : "s"}`,
      html: emailLayout({ title: "Holiday package alerts", body: `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, cta: { label: "Open package bookings", href: "https://admin.tripcod.com/package-bookings" } }),
    }).catch(() => {});
    sent += 1;
  }
  return sent;
}

export async function tripReminders(env: Env, db: Db) {
  const today = todayIso();
  const rows = await db.select().from(packageBookings).where(and(
    eq(packageBookings.status, "CONFIRMED"), isNull(packageBookings.tripReminderSentAt), isNull(packageBookings.anonymizedAt),
    gte(packageBookings.travelDate, today), lte(packageBookings.travelDate, addDays(today, 3)),
  )).limit(100);
  let n = 0;
  for (const b of rows) {
    const [claimed] = await db.update(packageBookings).set({ tripReminderSentAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), isNull(packageBookings.tripReminderSentAt))).returning({ id: packageBookings.id });
    if (!claimed) continue;
    const s = await getPackageOpsSettings(env, b.tenantId);
    const left = outstanding(b);
    await message(env, db, b, {
      subject: `Your trip starts ${longDate(b.travelDate)}: ${b.packageTitle}`, title: "Your holiday is almost here",
      body: `<p>Hi ${esc(b.contactName)},</p><p>Your trip starts on <strong>${longDate(b.travelDate)}</strong>. Please carry your passport, visa (if needed) and this voucher.</p>${left > 0 ? `<p><strong>Balance still due: ${fmt(left, b.currency)}.</strong></p>` : ""}`,
      rows: [["Booking reference", b.reference], ...(s.emergencyPhone ? [["24/7 emergency line", s.emergencyPhone] as [string, string]] : [])],
      cta: { label: "Open your voucher", href: docUrl(b, "voucher") },
      whatsapp: `🧳 Your Tripcod trip ${b.reference} (${b.packageTitle}) starts ${longDate(b.travelDate)}. Voucher: ${docUrl(b, "voucher")}${s.emergencyPhone ? `\nEmergency: ${s.emergencyPhone}` : ""}`,
      key: `pkg-reminder:${b.id}`,
    });
    n += 1;
  }
  return n;
}

export async function reviewRequests(env: Env, db: Db) {
  const today = todayIso();
  const rows = await db.select().from(packageBookings).where(and(
    inArray(packageBookings.status, ["CONFIRMED", "COMPLETED"]), isNull(packageBookings.reviewRequestSentAt), isNull(packageBookings.anonymizedAt),
    gte(packageBookings.returnDate, addDays(today, -7)), lte(packageBookings.returnDate, addDays(today, -1)),
  )).limit(100);
  let n = 0;
  for (const b of rows) {
    const [claimed] = await db.update(packageBookings).set({ reviewRequestSentAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), isNull(packageBookings.reviewRequestSentAt))).returning({ id: packageBookings.id });
    if (!claimed) continue;
    const link = `${customerBookingUrl(b)}#review`;
    await message(env, db, b, {
      subject: `How was ${b.packageTitle}?`, title: "Welcome back! How was your trip?",
      body: `<p>Hi ${esc(b.contactName)},</p><p>We hope you had a wonderful time. A short review helps other travellers and helps us improve.</p>`,
      cta: { label: "Write a review", href: link },
      whatsapp: `Welcome back from ${b.packageTitle}! ⭐ Tell us how it went: ${link}`,
      key: `pkg-review:${b.id}`, category: "general",
    });
    n += 1;
  }
  return n;
}

export async function abandonedBookings(env: Env, db: Db) {
  const rows = await db.select({ b: packageBookings, slug: tourPackages.slug }).from(packageBookings)
    .innerJoin(tourPackages, eq(tourPackages.id, packageBookings.packageId))
    .where(and(
      eq(packageBookings.status, "EXPIRED"), eq(packageBookings.channel, "B2C_WEB"), isNull(packageBookings.abandonedEmailSentAt),
      isNull(packageBookings.anonymizedAt), sql`${packageBookings.consentAt} IS NOT NULL`, sql`${packageBookings.paidAmount} = 0`,
      gte(packageBookings.createdAt, new Date(Date.now() - 48 * 3600_000)),
    )).limit(100);
  let n = 0;
  for (const { b, slug } of rows) {
    const [claimed] = await db.update(packageBookings).set({ abandonedEmailSentAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), isNull(packageBookings.abandonedEmailSentAt))).returning({ id: packageBookings.id });
    if (!claimed) continue;
    // Skip when the customer already re-booked the same package.
    const [rebooked] = await db.select({ id: packageBookings.id }).from(packageBookings).where(and(
      eq(packageBookings.packageId, b.packageId), eq(packageBookings.contactEmail, b.contactEmail), inArray(packageBookings.status, ["HELD", "CONFIRMED"]),
    )).limit(1);
    if (rebooked) continue;
    const link = `${SITE_URL}/holidays/${encodeURIComponent(slug)}?resume=${encodeURIComponent(b.reference)}`;
    await sendMail(env, db, b.tenantId, {
      to: b.contactEmail, category: "booking", idempotencyKey: `pkg-abandoned:${b.id}`,
      subject: `Still thinking about ${b.packageTitle}?`,
      html: emailLayout({
        title: "Your holiday is waiting",
        body: `<p>Hi ${esc(b.contactName)},</p><p>Your booking for <strong>${esc(b.packageTitle)}</strong> on ${longDate(b.travelDate)} was not completed, so the seats were released. Availability can change, so book again soon if you still want to go.</p>`,
        cta: { label: "Continue booking", href: link },
      }),
    }).catch(() => {});
    n += 1;
  }
  return n;
}

// Cashback for completed trips by signed-in customers (wallet is in INR).
export function cashbackAmount(b: Pick<PackageBookingRow, "totalAmount" | "priceLines">, percent: number) {
  const { taxable } = invoiceBreakdown(b.priceLines ?? []);
  return round2(Math.max(0, (taxable || num(b.totalAmount)) * Math.min(Math.max(percent, 0), 20) / 100));
}

export async function creditCashback(env: Env, db: Db) {
  const rows = await db.select().from(packageBookings).where(and(
    eq(packageBookings.status, "COMPLETED"), eq(packageBookings.paymentStatus, "PAID"),
    sql`${packageBookings.userId} IS NOT NULL`, isNull(packageBookings.cashbackCreditedAt),
  )).limit(100);
  let n = 0;
  const settingsCache = new Map<string, PackageOpsSettings>();
  for (const b of rows) {
    const s = settingsCache.get(b.tenantId) ?? await getPackageOpsSettings(env, b.tenantId);
    settingsCache.set(b.tenantId, s);
    const [claimed] = await db.update(packageBookings).set({ cashbackCreditedAt: new Date() })
      .where(and(eq(packageBookings.id, b.id), isNull(packageBookings.cashbackCreditedAt))).returning({ id: packageBookings.id });
    if (!claimed || !(s.cashbackPercent > 0)) continue;
    let amount = cashbackAmount(b, s.cashbackPercent);
    if (b.currency !== "INR") {
      const fx = await getFx(env, b.tenantId).catch(() => null);
      const rate = fx?.rates[b.currency as "AED" | "USD"] ?? null;
      amount = rate ? round2(amount * rate) : 0;
    }
    if (amount <= 0) continue;
    try {
      const wallet = await getOrCreateCustomerWallet(db, b.tenantId, b.userId!);
      await creditWallet(db, wallet.id, amount, "BOOKING_BONUS", { paymentId: `pkg-cashback:${b.id}`, note: `${s.cashbackPercent}% cashback on holiday ${b.reference}` });
      n += 1;
    } catch (err) {
      console.error("[package-ops] cashback", b.reference, err);
      await db.update(packageBookings).set({ cashbackCreditedAt: null }).where(eq(packageBookings.id, b.id)).catch(() => {});
    }
  }
  return n;
}

export async function waitlistOffers(env: Env, db: Db) {
  const deps = await db.selectDistinct({ id: packageWaitlist.departureId }).from(packageWaitlist)
    .where(and(eq(packageWaitlist.status, "WAITING"), sql`${packageWaitlist.departureId} IS NOT NULL`)).limit(100);
  let n = 0;
  for (const d of deps) if (d.id) n += await offerWaitlistSeats(env, db, d.id).catch(() => 0);
  return n;
}

// For documents: the package and its day-by-day plan.
export async function packageForDocs(db: Db, packageId: string) {
  const [pkg] = await db.select().from(tourPackages).where(eq(tourPackages.id, packageId)).limit(1);
  const days = pkg ? await db.select().from(packageItineraryDays).where(eq(packageItineraryDays.packageId, pkg.id)).orderBy(asc(packageItineraryDays.dayNumber)) : [];
  return { pkg: pkg ?? null, days };
}
