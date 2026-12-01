// Operations reactions to package bookings (documents, WhatsApp, waitlist,
// staff alerts, reminders, cashback…). Called from lib/packages.ts.
// Every function must swallow its own errors.

import type { Db } from "@tripcod/db";
import type { Env } from "../types.js";
import type { PackageBookingRow } from "./packages.js";
import {
  abandonedBookings, creditCashback, offerWaitlistSeats, recordEvent, reviewRequests, sendDocumentsEmail,
  staffAlerts, tripReminders, waitlistOffers,
} from "./package-ops.js";

async function safe<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); } catch (err) { console.error(`[package-ops] ${label}`, err); return null; }
}

export const opsHooks = {
  async onBookingPaid(env: Env, db: Db, booking: PackageBookingRow, info: { firstConfirm: boolean; amount: number; kind: string }): Promise<void> {
    if (!info.firstConfirm) return;
    await safe("booked event", () => recordEvent(db, {
      tenantId: booking.tenantId, packageId: booking.packageId, type: "BOOKED", affiliateCode: booking.affiliateCode,
      meta: { channel: booking.channel, currency: booking.currency, amount: Number(booking.totalAmount) },
    }));
    // Documents email (+ WhatsApp confirmation when enabled). Claimed once per booking.
    await safe("documents", () => sendDocumentsEmail(env, db, booking));
  },

  async onBookingCancelled(env: Env, db: Db, booking: PackageBookingRow, _info: { previousStatus: string }): Promise<void> {
    if (booking.departureId) await safe("waitlist offer", () => offerWaitlistSeats(env, db, booking.departureId!));
  },

  // Cron (every 15 min): staff alerts, trip reminders, review requests, abandoned-booking emails, cashback, waitlist offers.
  async sweep(env: Env, db: Db): Promise<unknown> {
    return {
      alerts: await safe("alerts", () => staffAlerts(env, db)),
      tripReminders: await safe("trip reminders", () => tripReminders(env, db)),
      reviewRequests: await safe("review requests", () => reviewRequests(env, db)),
      abandoned: await safe("abandoned", () => abandonedBookings(env, db)),
      cashback: await safe("cashback", () => creditCashback(env, db)),
      waitlist: await safe("waitlist", () => waitlistOffers(env, db)),
    };
  },
};
