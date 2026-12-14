// Confirms holiday package payments by asking Nomod directly, so a booking
// doesn't stay "Unpaid" when Nomod's webhook never arrives (webhook not set up
// for this payment type, wrong signing secret, delivery failure…).
//
// Nomod API: GET /v1/charges?link_id=<link id>&status=paid (header X-API-KEY)
//   → { count, results: [{ id, status, total, currency, ... }] }
//   charge.status ∈ authorised | cancelled | created | disputed | paid | refunded | partially_refunded | failed
// A charge counts as payment for our row when it is "paid" (or refunded after
// being paid), in the same currency, for at least the amount we asked.
//
// Runs when the customer comes back to the booking page, when staff open or
// re-check a booking, and every 15 minutes for recent unpaid links.

import { and, desc, eq, gte, inArray } from "drizzle-orm";
import type { Db } from "@tripcod/db";
import { packageBookings, packagePayments } from "@tripcod/db/schema";
import type { Env } from "../types.js";
import { resolveNomodApiKey } from "./payment-gateway.js";
import { applyPackagePayment } from "./packages.js";

type PaymentRow = typeof packagePayments.$inferSelect;

export interface NomodCharge { id?: string; status?: string; total?: string | number; currency?: string }

const PAID = new Set(["paid", "refunded", "partially_refunded"]);

// Picks the Nomod charge that pays this row, if any.
export function paidChargeFor(pay: Pick<PaymentRow, "amount" | "currency">, charges: NomodCharge[]): NomodCharge | null {
  const want = Number(pay.amount);
  return charges.find((ch) =>
    PAID.has(String(ch.status ?? "").toLowerCase())
    && String(ch.currency ?? pay.currency).toUpperCase() === String(pay.currency).toUpperCase()
    && Number(ch.total) + 0.01 >= want,
  ) ?? null;
}

export async function fetchLinkCharges(apiKey: string, linkId: string): Promise<NomodCharge[]> {
  const url = `https://api.nomod.com/v1/charges?link_id=${encodeURIComponent(linkId)}&page_size=20`;
  const res = await fetch(url, { headers: { "X-API-KEY": apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Nomod ${res.status}: ${raw.slice(0, 200)}`);
  const body = JSON.parse(raw) as { results?: NomodCharge[] };
  return Array.isArray(body.results) ? body.results : [];
}

export type CheckResult = { paymentId: string; outcome: "PAID" | "NOT_PAID" | "ERROR"; chargeId?: string; error?: string };

// Checks the given pending Nomod rows (one tenant) and applies any that were paid.
async function checkPayments(env: Env, db: Db, tenantId: string, rows: PaymentRow[]): Promise<CheckResult[]> {
  const apiKey = await resolveNomodApiKey(env, tenantId);
  if (!apiKey) return rows.map((p) => ({ paymentId: p.id, outcome: "ERROR" as const, error: "Nomod API key is not set" }));
  const out: CheckResult[] = [];
  for (const p of rows) {
    if (!p.gatewayOrderId) continue;
    try {
      const charge = paidChargeFor(p, await fetchLinkCharges(apiKey, p.gatewayOrderId));
      if (!charge) { out.push({ paymentId: p.id, outcome: "NOT_PAID" }); continue; }
      await applyPackagePayment(env, db, p.id, charge.id ?? p.gatewayOrderId);
      console.info(`[packages] Nomod charge ${charge.id} confirmed payment ${p.id} without webhook`);
      out.push({ paymentId: p.id, outcome: "PAID", chargeId: charge.id });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error("[packages] Nomod check failed", p.id, error);
      out.push({ paymentId: p.id, outcome: "ERROR", error });
    }
  }
  return out;
}

function pendingNomod(bookingIds: string[], since?: Date) {
  return and(
    inArray(packagePayments.packageBookingId, bookingIds), eq(packagePayments.gateway, "NOMOD"), inArray(packagePayments.status, ["PENDING", "FAILED"]),
    since ? gte(packagePayments.createdAt, since) : undefined,
  );
}

// One booking (booking page, admin). Throttled per booking unless forced.
export async function checkBookingNomodPayments(env: Env, db: Db, b: Pick<typeof packageBookings.$inferSelect, "id" | "tenantId">, opts: { force?: boolean } = {}) {
  if (!opts.force) {
    const key = `pkg_nomod_check:${b.id}`;
    try {
      // At most one check every 8 s per booking (the return page polls every 3 s).
      const last = Number(await env.SESSIONS_KV.get(key));
      if (last && Date.now() - last < 8_000) return [];
      await env.SESSIONS_KV.put(key, String(Date.now()), { expirationTtl: 60 });   // 60 s is the KV minimum
    } catch {}
  }
  const rows = await db.select().from(packagePayments).where(pendingNomod([b.id])).orderBy(desc(packagePayments.createdAt)).limit(10);
  return rows.length ? checkPayments(env, db, b.tenantId, rows) : [];
}

// Cron / admin: unpaid Nomod links created in the last `hours` (every 15 min: 6 h; every 4 h and on demand: 3 days).
export async function sweepPackageNomodPayments(env: Env, db: Db, hours = 6) {
  const since = new Date(Date.now() - hours * 3600_000);
  const rows = await db.select({ pay: packagePayments, tenantId: packageBookings.tenantId }).from(packagePayments)
    .innerJoin(packageBookings, eq(packageBookings.id, packagePayments.packageBookingId))
    .where(and(eq(packagePayments.gateway, "NOMOD"), inArray(packagePayments.status, ["PENDING", "FAILED"]), gte(packagePayments.createdAt, since)))
    .orderBy(desc(packagePayments.createdAt)).limit(100);
  const byTenant = new Map<string, PaymentRow[]>();
  for (const r of rows) byTenant.set(r.tenantId, [...(byTenant.get(r.tenantId) ?? []), r.pay]);
  let paid = 0, checked = 0, errors = 0;
  for (const [tenantId, list] of byTenant) {
    for (const r of await checkPayments(env, db, tenantId, list)) {
      checked += 1;
      if (r.outcome === "PAID") paid += 1;
      if (r.outcome === "ERROR") errors += 1;
    }
  }
  return { checked, paid, errors };
}
