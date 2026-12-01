// Operations reactions to package bookings (documents, WhatsApp, waitlist,
// staff alerts, reminders, cashback…). Called from lib/packages.ts.
// Every function must swallow its own errors.

import type { Db } from "@tripcod/db";
import type { Env } from "../types.js";
import type { PackageBookingRow } from "./packages.js";

export const opsHooks = {
  async onBookingPaid(_env: Env, _db: Db, _booking: PackageBookingRow, _info: { firstConfirm: boolean; amount: number; kind: string }): Promise<void> {},
  async onBookingCancelled(_env: Env, _db: Db, _booking: PackageBookingRow, _info: { previousStatus: string }): Promise<void> {},
  // Cron (every 15 min): staff alerts, trip reminders, review requests, abandoned-booking emails, cashback, waitlist offers.
  async sweep(_env: Env, _db: Db): Promise<unknown> { return null; },
};
